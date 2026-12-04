// Clicking the toolbar icon opens the side panel.
chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(console.error);

// The device token lives in storage.local. Keep it out of reach of any page script context.
chrome.storage.local.setAccessLevel?.({ accessLevel: "TRUSTED_CONTEXTS" }).catch(console.error);

// Alt+Shift+C on a profile: open the panel there, and tell an open panel to capture it. The panel
// reads the page itself; nothing runs in the page from here.
chrome.commands.onCommand.addListener((command, tab) => {
  if (command !== "capture") return;
  if (tab?.id !== undefined) chrome.sidePanel.open({ tabId: tab.id }).catch(() => {});
  chrome.runtime.sendMessage({ type: "capture-shortcut" }).catch(() => {});
});
