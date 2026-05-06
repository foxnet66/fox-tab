const tabsListEl = document.getElementById("tabs-list");
const searchInputEl = document.getElementById("search-input");
const totalTabsEl = document.getElementById("total-tabs");
const visibleGroupsEl = document.getElementById("visible-groups");
const savedListEl = document.getElementById("saved-list");
const autosaveToggleEl = document.getElementById("autosave-toggle");
const fallbackIcon =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='16' height='16'%3E%3Crect width='16' height='16' rx='3' fill='%23d1d5db'/%3E%3C/svg%3E";
const SAVED_ITEMS_KEY = "save_for_later_items";
const AUTO_SAVE_KEY = "save_for_later_auto_save_on_close";
const collapsedGroups = new Set();
const latestTabsById = new Map();
let savedItems = [];
let autoSaveOnClose = false;
let allTabs = [];
let renderInProgress = false;
let renderQueued = false;
let renderScheduled = false;

function getDomain(url) {
  if (!url) {
    return "other";
  }

  try {
    const parsed = new URL(url);
    const hostname = parsed.hostname.replace(/^www\./, "");
    return hostname || "other";
  } catch (error) {
    return "other";
  }
}

function simplifyUrl(url) {
  if (!url) {
    return "No URL";
  }

  try {
    const parsed = new URL(url);
    const host = parsed.hostname.replace(/^www\./, "");
    const path = parsed.pathname === "/" ? "" : parsed.pathname;
    return `${host}${path}`;
  } catch (error) {
    return url.replace(/^https?:\/\//, "");
  }
}

function createEmptyState(hasQuery) {
  const li = document.createElement("li");
  li.className = "empty";
  const icon = document.createElement("div");
  icon.className = "empty-icon";
  icon.textContent = hasQuery ? "🔎" : "📂";

  const title = document.createElement("div");
  title.className = "empty-title";
  title.textContent = hasQuery ? "No matching tabs" : "No open tabs found";

  const description = document.createElement("div");
  description.className = "empty-description";
  description.textContent = hasQuery
    ? "Try a different keyword for title or URL."
    : "Open a tab and come back to see it here.";

  li.append(icon, title, description);
  return li;
}

function createSavedItemFromTab(tab) {
  return {
    id: `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    title: tab.title || "Untitled tab",
    url: tab.url || "",
    favIconUrl: tab.favIconUrl || "",
    domain: getDomain(tab.url || ""),
    savedAt: Date.now(),
  };
}

function getSavedItemDedupKey(item) {
  return `${item.url || ""}::${item.title || ""}`;
}

async function persistSavedItems() {
  try {
    await chrome.storage.local.set({
      [SAVED_ITEMS_KEY]: savedItems,
    });
  } catch (error) {
    localStorage.setItem(SAVED_ITEMS_KEY, JSON.stringify(savedItems));
  }
}

async function persistAutoSavePreference() {
  try {
    await chrome.storage.local.set({
      [AUTO_SAVE_KEY]: autoSaveOnClose,
    });
  } catch (error) {
    localStorage.setItem(AUTO_SAVE_KEY, JSON.stringify(autoSaveOnClose));
  }
}

function formatTimeAgo(timestamp) {
  const diffMs = Date.now() - timestamp;
  const diffMin = Math.floor(diffMs / 60000);
  if (diffMin < 1) {
    return "just now";
  }
  if (diffMin < 60) {
    return `${diffMin} min ago`;
  }
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) {
    return `${diffHour} hr ago`;
  }
  const diffDay = Math.floor(diffHour / 24);
  return `${diffDay} day${diffDay > 1 ? "s" : ""} ago`;
}

async function saveTabForLater(tab) {
  if (!tab) {
    return;
  }

  const item = createSavedItemFromTab(tab);
  const dedupKey = getSavedItemDedupKey(item);
  savedItems = savedItems.filter((saved) => getSavedItemDedupKey(saved) !== dedupKey);
  savedItems.unshift(item);
  await persistSavedItems();
  renderSavedList();
}

async function removeSavedItem(itemId) {
  savedItems = savedItems.filter((item) => item.id !== itemId);
  await persistSavedItems();
  renderSavedList();
}

async function restoreSavedItem(item) {
  if (!item.url) {
    return;
  }

  await chrome.tabs.create({ url: item.url, active: false });
  await removeSavedItem(item.id);
  requestRenderSync();
}

function createSavedEmptyState() {
  const li = document.createElement("li");
  li.className = "saved-empty";
  li.textContent = "No saved tabs yet.";
  return li;
}

function createSavedListItem(item) {
  const li = document.createElement("li");
  li.className = "saved-item";

  const main = document.createElement("div");
  main.className = "saved-main";

  const textWrap = document.createElement("div");
  textWrap.className = "saved-text";
  const title = document.createElement("div");
  title.className = "saved-title";
  title.textContent = item.title || "Untitled tab";
  const url = document.createElement("div");
  url.className = "saved-url";
  url.textContent = simplifyUrl(item.url || "");
  const meta = document.createElement("div");
  meta.className = "saved-meta";
  meta.textContent = `${item.domain || "other"} · ${formatTimeAgo(item.savedAt || Date.now())}`;
  textWrap.append(title, url, meta);

  const restoreBtn = document.createElement("button");
  restoreBtn.className = "saved-action saved-action-restore";
  restoreBtn.type = "button";
  restoreBtn.textContent = "Restore";
  restoreBtn.setAttribute("title", "Restore tab");
  restoreBtn.setAttribute("aria-label", `Restore ${item.title || "tab"}`);
  restoreBtn.addEventListener("click", () => {
    void restoreSavedItem(item);
  });

  const deleteBtn = document.createElement("button");
  deleteBtn.className = "saved-action saved-action-remove";
  deleteBtn.type = "button";
  deleteBtn.textContent = "Remove";
  deleteBtn.setAttribute("title", "Delete saved tab");
  deleteBtn.setAttribute("aria-label", `Delete saved ${item.title || "tab"}`);
  deleteBtn.addEventListener("click", () => {
    void removeSavedItem(item.id);
  });

  main.append(textWrap, restoreBtn, deleteBtn);
  li.append(main);
  return li;
}

function renderSavedList() {
  if (!savedListEl) {
    return;
  }

  savedListEl.innerHTML = "";
  if (savedItems.length === 0) {
    savedListEl.appendChild(createSavedEmptyState());
    return;
  }

  for (const item of savedItems) {
    savedListEl.appendChild(createSavedListItem(item));
  }
}

function groupTabsByDomain(tabs) {
  const grouped = new Map();

  for (const tab of tabs) {
    const domain = getDomain(tab.url || "");
    if (!grouped.has(domain)) {
      grouped.set(domain, []);
    }
    grouped.get(domain).push(tab);
  }

  const groups = [];
  for (const [domain, domainTabs] of grouped.entries()) {
    domainTabs.sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0));
    groups.push({
      domain,
      tabs: domainTabs,
    });
  }

  groups.sort((a, b) => b.tabs.length - a.tabs.length);
  return groups;
}

function createTabItem(tab) {
  const li = document.createElement("li");
  li.className = "tab-item";
  if (tab.active) {
    li.classList.add("active");
  }
  li.tabIndex = 0;
  li.setAttribute("role", "button");
  li.setAttribute("aria-label", `Switch to ${tab.title || "Untitled tab"}`);

  const main = document.createElement("div");
  main.className = "tab-main";

  const favicon = document.createElement("img");
  favicon.className = "favicon";
  favicon.src = tab.favIconUrl || fallbackIcon;
  favicon.alt = "";
  favicon.addEventListener("error", () => {
    favicon.src = fallbackIcon;
  });

  const textWrap = document.createElement("div");
  textWrap.className = "tab-text";

  const title = document.createElement("div");
  title.className = "tab-title";
  title.textContent = tab.title || "Untitled tab";

  const url = document.createElement("div");
  url.className = "tab-url";
  url.textContent = simplifyUrl(tab.url || "");

  const actions = document.createElement("div");
  actions.className = "tab-actions";

  const saveBtn = document.createElement("button");
  saveBtn.className = "save-btn";
  saveBtn.type = "button";
  const saveIcon = document.createElement("span");
  saveIcon.className = "save-icon";
  saveIcon.setAttribute("aria-hidden", "true");
  saveIcon.textContent = "+";
  saveBtn.appendChild(saveIcon);
  saveBtn.setAttribute("title", "Save and close tab");
  saveBtn.setAttribute("aria-label", `Save ${tab.title || "tab"} for later`);
  saveBtn.addEventListener("click", async (event) => {
    event.stopPropagation();
    try {
      await saveTabForLater(tab);
    } catch (error) {
      console.error("Failed to save tab for later", error);
    }

    try {
      if (typeof tab.id === "number") {
        await chrome.tabs.remove(tab.id);
      }
    } catch (error) {
      console.error("Failed to close tab after save", error);
    }

    requestRenderSync();
  });

  const closeBtn = document.createElement("button");
  closeBtn.className = "close-btn";
  closeBtn.type = "button";
  const closeIcon = document.createElement("span");
  closeIcon.className = "close-icon";
  closeIcon.setAttribute("aria-hidden", "true");
  closeIcon.textContent = "x";
  closeBtn.appendChild(closeIcon);
  closeBtn.setAttribute("aria-label", `Close ${tab.title || "tab"}`);
  closeBtn.setAttribute("title", "Close tab");
  closeBtn.addEventListener("click", async (event) => {
    event.stopPropagation();
    if (!tab.id) {
      return;
    }
    if (autoSaveOnClose) {
      void saveTabForLater(tab);
    }
    await chrome.tabs.remove(tab.id);
    requestRenderSync();
  });

  async function activateTab() {
    if (!tab.id || !tab.windowId) {
      return;
    }
    await chrome.tabs.update(tab.id, { active: true });
    await chrome.windows.update(tab.windowId, { focused: true });
  }

  li.addEventListener("click", () => {
    void activateTab();
  });

  li.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      void activateTab();
    }
  });

  textWrap.append(title, url);
  main.append(favicon, textWrap);
  actions.append(saveBtn, closeBtn);
  li.append(main, actions);
  return li;
}

function createGroupItem(group) {
  const groupLi = document.createElement("li");
  groupLi.className = "group";

  const header = document.createElement("div");
  header.className = "group-header";

  const meta = document.createElement("div");
  meta.className = "group-meta";

  const domainEl = document.createElement("div");
  domainEl.className = "group-domain";
  domainEl.textContent = group.domain;

  const countEl = document.createElement("div");
  countEl.className = "group-count";
  countEl.textContent = `${group.tabs.length} tab${group.tabs.length > 1 ? "s" : ""}`;

  const collapseBtn = document.createElement("button");
  collapseBtn.className = "group-btn collapse-toggle-btn";
  collapseBtn.type = "button";
  const isCollapsed = collapsedGroups.has(group.domain);
  const collapseIcon = document.createElement("span");
  collapseIcon.className = "collapse-toggle-icon";
  collapseIcon.setAttribute("aria-hidden", "true");
  const collapseLabel = document.createElement("span");
  collapseLabel.className = "collapse-toggle-label";
  collapseBtn.append(collapseIcon, collapseLabel);

  function setCollapseButtonState(collapsed) {
    collapseIcon.textContent = collapsed ? ">" : "v";
    collapseLabel.textContent = collapsed ? "Expand" : "Collapse";
  }

  setCollapseButtonState(isCollapsed);

  const closeAllBtn = document.createElement("button");
  closeAllBtn.className = "group-btn close-all-btn";
  closeAllBtn.type = "button";
  const closeAllIcon = document.createElement("span");
  closeAllIcon.className = "close-all-icon";
  closeAllIcon.setAttribute("aria-hidden", "true");
  closeAllIcon.textContent = "x";
  const closeAllLabel = document.createElement("span");
  closeAllLabel.className = "close-all-label";
  closeAllLabel.textContent = "Close all";
  closeAllBtn.append(closeAllIcon, closeAllLabel);
  closeAllBtn.setAttribute("aria-label", `Close all tabs for ${group.domain}`);
  closeAllBtn.addEventListener("click", async () => {
    const tabIds = group.tabs
      .map((tab) => tab.id)
      .filter((id) => typeof id === "number");

    if (tabIds.length === 0) {
      return;
    }

    if (autoSaveOnClose) {
      for (const tab of group.tabs) {
        void saveTabForLater(tab);
      }
    }

    await chrome.tabs.remove(tabIds);
    requestRenderSync();
  });

  const groupTabsEl = document.createElement("ul");
  groupTabsEl.className = "group-tabs";
  groupTabsEl.hidden = isCollapsed;

  collapseBtn.addEventListener("click", () => {
    if (collapsedGroups.has(group.domain)) {
      collapsedGroups.delete(group.domain);
      groupTabsEl.hidden = false;
      setCollapseButtonState(false);
      return;
    }

    collapsedGroups.add(group.domain);
    groupTabsEl.hidden = true;
    setCollapseButtonState(true);
  });

  for (const tab of group.tabs) {
    groupTabsEl.appendChild(createTabItem(tab));
  }

  meta.append(domainEl, countEl);
  header.append(meta, collapseBtn, closeAllBtn);
  groupLi.append(header, groupTabsEl);
  return groupLi;
}

function updateStats(totalTabs, visibleGroupCount) {
  if (totalTabsEl) {
    totalTabsEl.textContent = `Total tabs: ${totalTabs}`;
  }
  if (visibleGroupsEl) {
    visibleGroupsEl.textContent = `Visible groups: ${visibleGroupCount}`;
  }
}

function filterTabs(tabs, query) {
  const term = query.trim().toLowerCase();
  if (!term) {
    return tabs;
  }

  return tabs.filter((tab) => {
    const title = (tab.title || "").toLowerCase();
    const url = (tab.url || "").toLowerCase();
    return title.includes(term) || url.includes(term);
  });
}

function renderTabs(filteredTabs, hasQuery) {
  if (!tabsListEl) {
    return;
  }

  tabsListEl.innerHTML = "";

  const groups = groupTabsByDomain(filteredTabs);
  updateStats(allTabs.length, groups.length);

  if (filteredTabs.length === 0) {
    tabsListEl.appendChild(createEmptyState(hasQuery));
    return;
  }

  for (const group of groups) {
    tabsListEl.appendChild(createGroupItem(group));
  }
}

function renderFromCurrentState() {
  const query = searchInputEl ? searchInputEl.value : "";
  const filteredTabs = filterTabs(allTabs, query);
  renderTabs(filteredTabs, Boolean(query.trim()));
}

async function runRenderQueue() {
  if (renderInProgress) {
    renderQueued = true;
    return;
  }

  renderInProgress = true;
  try {
    do {
      renderQueued = false;
      allTabs = await chrome.tabs.query({});
      latestTabsById.clear();
      for (const tab of allTabs) {
        if (typeof tab.id === "number") {
          latestTabsById.set(tab.id, tab);
        }
      }
      renderFromCurrentState();
    } while (renderQueued);
  } finally {
    renderInProgress = false;
  }
}

function requestRenderSync() {
  if (renderScheduled) {
    return;
  }

  renderScheduled = true;
  setTimeout(() => {
    renderScheduled = false;
    void runRenderQueue();
  }, 0);
}

async function loadPersistedState() {
  try {
    const stored = await chrome.storage.local.get([SAVED_ITEMS_KEY, AUTO_SAVE_KEY]);
    savedItems = Array.isArray(stored[SAVED_ITEMS_KEY]) ? stored[SAVED_ITEMS_KEY] : [];
    autoSaveOnClose = Boolean(stored[AUTO_SAVE_KEY]);
  } catch (error) {
    const savedItemsRaw = localStorage.getItem(SAVED_ITEMS_KEY);
    const autoSaveRaw = localStorage.getItem(AUTO_SAVE_KEY);
    savedItems = savedItemsRaw ? JSON.parse(savedItemsRaw) : [];
    autoSaveOnClose = autoSaveRaw ? Boolean(JSON.parse(autoSaveRaw)) : false;
  }
  if (autosaveToggleEl) {
    autosaveToggleEl.checked = autoSaveOnClose;
  }
  renderSavedList();
}

if (searchInputEl) {
  searchInputEl.addEventListener("input", () => {
    renderFromCurrentState();
  });
}

if (autosaveToggleEl) {
  autosaveToggleEl.addEventListener("change", () => {
    autoSaveOnClose = Boolean(autosaveToggleEl.checked);
    void persistAutoSavePreference();
  });
}

chrome.tabs.onCreated.addListener(() => {
  requestRenderSync();
});

chrome.tabs.onRemoved.addListener((tabId, removeInfo) => {
  if (autoSaveOnClose && !removeInfo.isWindowClosing) {
    const removedTab = latestTabsById.get(tabId);
    if (removedTab) {
      void saveTabForLater(removedTab);
    }
  }
  requestRenderSync();
});

chrome.tabs.onUpdated.addListener(() => {
  requestRenderSync();
});

chrome.tabs.onActivated.addListener(() => {
  requestRenderSync();
});

void loadPersistedState().then(() => {
  requestRenderSync();
});
