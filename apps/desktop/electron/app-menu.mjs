import { nativeCopy } from "./native-locale.mjs";
// Native application menu: template installation, the macOS/system menu
// actions that forward into the renderer (chat windows, settings, updates,
// sidebar, zoom),
// and Windows/Linux menu-bar visibility. Extracted from main.mjs as a
// factory (createRuntimeManager pattern); the NATIVE_MENU_* channels are
// consumed by the preload bridge.
import { BrowserWindow, Menu } from "electron";

const NATIVE_MENU_OPEN_SETTINGS_EVENT = "legalwork:native-menu:open-settings";
const NATIVE_MENU_OPEN_SESSION_WINDOW_EVENT = "legalwork:native-menu:open-session-window";
const NATIVE_MENU_TOGGLE_SIDEBAR_EVENT = "legalwork:native-menu:toggle-sidebar";
const NATIVE_MENU_CHECK_UPDATES_EVENT = "legalwork:native-menu:check-updates";
const NATIVE_MENU_ZOOM_EVENT = "legalwork:native-menu:zoom";
const NATIVE_MENU_SELECT_TAB_EVENT = "legalwork:native-menu:select-tab";

// LAWOSS: reportIssue = „Nahlásiť chybu alebo nápad…“; developerTools = vývojárske položky Zobrazenia (len mimo vydaného buildu).
export function createApplicationMenu({ appName, getWindow, collectSupportLogs, reportIssue, developerTools = true, getLocale = (_window) => "en" }) {
  let applicationMenuVisible = process.platform === "darwin";

  async function activeMenuWindow() {
    const focused = BrowserWindow.getFocusedWindow();
    return focused && !focused.isDestroyed() ? focused : await getWindow();
  }

  async function openSettingsFromNativeMenu() {
    const win = await activeMenuWindow();
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
    win.webContents.send(NATIVE_MENU_OPEN_SETTINGS_EVENT);
  }

  async function openSessionWindowFromNativeMenu(targetWindow) {
    const focusedWindow = targetWindow && !targetWindow.isDestroyed()
      ? targetWindow
      : BrowserWindow.getFocusedWindow();
    const win = focusedWindow && !focusedWindow.isDestroyed()
      ? focusedWindow
      : await getWindow();
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
    win.webContents.send(NATIVE_MENU_OPEN_SESSION_WINDOW_EVENT);
  }

  async function checkForUpdatesFromNativeMenu() {
    const win = await activeMenuWindow();
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
    win.webContents.send(NATIVE_MENU_CHECK_UPDATES_EVENT);
  }

  async function toggleSidebarFromNativeMenu() {
    const win = await activeMenuWindow();
    win.webContents.send(NATIVE_MENU_TOGGLE_SIDEBAR_EVENT);
  }

  // Zoom must flow through the renderer's font-zoom pathway so the persisted
  // preference and the applied webContents zoom factor never drift apart. The
  // built-in resetZoom/zoomIn/zoomOut roles bypass that pathway (and zoom
  // whichever webContents is focused, including the embedded browser view).
  async function zoomFromNativeMenu(action) {
    const win = await activeMenuWindow();
    win.webContents.send(NATIVE_MENU_ZOOM_EVENT, action);
  }

  async function selectTabFromNativeMenu(number, targetWindow) {
    const win = targetWindow && !targetWindow.isDestroyed() ? targetWindow : await activeMenuWindow();
    win.webContents.send(NATIVE_MENU_SELECT_TAB_EVENT, number);
  }

  function install() {
    const copy = nativeCopy(getLocale(BrowserWindow.getFocusedWindow()), appName);
    const isMac = process.platform === "darwin";
    const template = /** @type {import("electron").MenuItemConstructorOptions[]} */ ([
      ...(isMac
        ? [
            {
              label: appName,
              submenu: [
                { role: "about", label: copy.about },
                {
                  label: copy.updates,
                  click: () => {
                    void checkForUpdatesFromNativeMenu();
                  },
                },
                { type: "separator" },
                {
                  label: copy.settings,
                  accelerator: "Command+,",
                  click: () => {
                    void openSettingsFromNativeMenu();
                  },
                },
                { type: "separator" },
                { role: "services" },
                { type: "separator" },
                { role: "hide", label: copy.hide },
                { role: "hideOthers" },
                { role: "unhide" },
                { type: "separator" },
                { role: "quit", label: copy.quit },
              ],
            },
          ]
        : []),
      {
        id: "File", label: copy.file,
        submenu: [
          {
            label: copy.newWindow,
            click: (_menuItem, targetWindow) => {
              void openSessionWindowFromNativeMenu(targetWindow);
            },
          },
          { type: "separator" },
          ...(isMac
            ? []
            : [
                {
                  label: copy.settings,
                  accelerator: "Control+,",
                  click: () => {
                    void openSettingsFromNativeMenu();
                  },
                },
                { type: "separator" },
              ]),
          { role: "close" },
        ],
      },
      {
        id: "Edit", label: copy.edit,
        submenu: [
          { role: "undo" },
          { role: "redo" },
          { type: "separator" },
          { role: "cut" },
          { role: "copy" },
          { role: "paste" },
          ...(isMac
            ? [
                { role: "pasteAndMatchStyle" },
                { role: "delete" },
                { role: "selectAll" },
                { type: "separator" },
                {
                  label: copy.speech,
                  submenu: [
                    { role: "startSpeaking" },
                    { role: "stopSpeaking" },
                  ],
                },
                { type: "separator" },
                {
                  label: copy.settings,
                  click: () => {
                    void openSettingsFromNativeMenu();
                  },
                },
              ]
            : [
                { role: "delete" },
                { type: "separator" },
                { role: "selectAll" },
              ]),
        ],
      },
      {
        id: "View", label: copy.view,
        submenu: [
          {
            label: "Select Tab",
            submenu: Array.from({ length: 9 }, (_, index) => ({
              label: index === 8 ? "Last Tab" : `Tab ${index + 1}`,
              accelerator: `CommandOrControl+${index + 1}`,
              click: (_menuItem, targetWindow) => {
                void selectTabFromNativeMenu(index + 1, targetWindow);
              },
            })),
          },
          {
            label: copy.sidebar,
            accelerator: "CommandOrControl+B",
            click: () => {
              void toggleSidebarFromNativeMenu();
            },
          },
          { type: "separator" },
          ...(developerTools ? [{ role: "reload" }, { role: "forceReload" }, { role: "toggleDevTools" }, { type: "separator" }] : []),
          {
            label: copy.actualSize,
            accelerator: "CommandOrControl+0",
            click: () => {
              void zoomFromNativeMenu("reset");
            },
          },
          {
            label: copy.zoomIn,
            accelerator: "CommandOrControl+Plus",
            click: () => {
              void zoomFromNativeMenu("in");
            },
          },
          {
            label: copy.zoomOut,
            accelerator: "CommandOrControl+-",
            click: () => {
              void zoomFromNativeMenu("out");
            },
          },
          { type: "separator" },
          { role: "togglefullscreen" },
        ],
      },
      {
        id: "Window", label: copy.window,
        submenu: [
          { role: "minimize" },
          { role: "zoom" },
          ...(isMac
            ? [
                { type: "separator" },
                { role: "front" },
                { type: "separator" },
                { role: "window" },
              ]
            : [
                { role: "close" },
              ]),
        ],
      },
      // Help menu: support-log collection on every platform (works even when
      // the renderer is stuck on the boot error screen, since the menu is
      // native), plus the updater entry on non-mac (macOS keeps it in the app
      // menu).
      {
        role: "help", id: "Help", label: copy.help,
        submenu: [
          ...(reportIssue ? [{ label: copy.reportIssue, click: () => { reportIssue(); } }, { type: "separator" }] : []),
          {
            label: copy.support,
            click: () => {
              collectSupportLogs?.();
            },
          },
          ...(isMac
            ? []
            : [
                { type: "separator" },
                {
                  label: copy.updates,
                  click: () => {
                    void checkForUpdatesFromNativeMenu();
                  },
                },
              ]),
        ],
      },
    ]);

    const translateRoles = items => { for (const item of items) {
      if (!item.label && item.role && copy[item.role]) item.label = copy[item.role];
      if (item.submenu) translateRoles(item.submenu);
    } };
    translateRoles(template);
    Menu.setApplicationMenu(Menu.buildFromTemplate(template));
  }

  function applyVisibility(window) {
    if (process.platform === "darwin") return;
    window.setAutoHideMenuBar(false);
    // Windows menus live in the renderer title bar. Alt must not add a second row.
    window.setMenuBarVisibility(process.platform === "win32" ? false : applicationMenuVisible);
  }

  function popup(window, label, point) {
    if (process.platform !== "win32" || !window || window.isDestroyed()) return false;
    if (!["File", "Edit", "View", "Help"].includes(label)) return false;
    if (!Number.isFinite(point?.x) || !Number.isFinite(point?.y)) return false;
    const menu = Menu.getApplicationMenu()?.items.find((item) =>
      item.id === label || item.label.replace(/&/g, "") === label || (label === "Help" && item.role === "help"),
    )?.submenu;
    if (!menu) return false;
    const zoom = window.webContents.getZoomFactor();
    menu.popup({ window, x: Math.round(point.x * zoom), y: Math.round(point.y * zoom) });
    return true;
  }

  function setVisible(visible) {
    applicationMenuVisible = visible === true;
    for (const window of BrowserWindow.getAllWindows()) {
      applyVisibility(window);
    }
    return applicationMenuVisible;
  }

  return { install, applyVisibility, setVisible, popup };
}
