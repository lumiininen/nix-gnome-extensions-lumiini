import Meta from 'gi://Meta';
import Shell from 'gi://Shell';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {SettingsKey} from './constants.js';

function isSwitchableWindow(win) {
    if (!win || win.is_skip_taskbar())
        return false;
    const winType = win.get_window_type();
    return (
        winType === Meta.WindowType.NORMAL ||
        winType === Meta.WindowType.DIALOG ||
        winType === Meta.WindowType.MODAL_DIALOG
    );
}

/**
 * Queries, filters, activates, and manages Meta.Window instances for the 2D switcher
 * and Windows 10/11-style Show Desktop / Restore gestures in GNOME Shell 50.
 */
export class WindowManager {
    /**
     * @param {import('gi://Gio').default.Settings} settings
     */
    constructor(settings) {
        this._settings = settings;
        this._windowTracker = Shell.WindowTracker.get_default();
        /** @type {Set<Meta.Window>} */
        this._desktopMinimizedWindows = new Set();
    }

    /**
     * Returns an MRU-ordered array of switchable Meta.Window objects.
     *
     * @returns {Meta.Window[]}
     */
    getSwitchableWindows() {
        const currentWorkspaceOnly = this._settings.get_boolean(
            SettingsKey.CURRENT_WORKSPACE_ONLY
        );
        const activeWorkspace = global.workspace_manager.get_active_workspace();
        const workspaceFilter = currentWorkspaceOnly ? activeWorkspace : null;
        const tabList = global.display.get_tab_list(
            Meta.TabList.NORMAL,
            workspaceFilter
        );

        return tabList.filter(isSwitchableWindow);
    }

    /**
     * Resolves the Shell.App associated with a Meta.Window.
     *
     * @param {Meta.Window} metaWindow
     * @returns {Shell.App | null}
     */
    getWindowApp(metaWindow) {
        return this._windowTracker.get_window_app(metaWindow);
    }

    /**
     * Activates the target window, switching workspaces and exiting Overview if needed.
     *
     * @param {Meta.Window} metaWindow
     */
    activateWindow(metaWindow) {
        if (!metaWindow || !metaWindow.get_compositor_private())
            return;

        this._desktopMinimizedWindows.clear();

        const timestamp = global.get_current_time();
        const workspace = metaWindow.get_workspace();
        const workspaceIndex = workspace
            ? workspace.index()
            : global.workspace_manager.get_active_workspace_index();

        if (metaWindow.minimized)
            metaWindow.unminimize();

        Main.activateWindow(metaWindow, timestamp, workspaceIndex);
    }

    /**
     * Requests a graceful close of the target window (and any attached dialogs).
     *
     * @param {Meta.Window} metaWindow
     * @param {number} [timestamp=0]
     */
    closeWindow(metaWindow, timestamp = 0) {
        if (!metaWindow)
            return;
        this._desktopMinimizedWindows.delete(metaWindow);
        const time =
            timestamp ||
            global.get_current_time() ||
            global.display.get_current_time_roundtrip();
        metaWindow.foreach_transient(transient => {
            if (transient.is_attached_dialog())
                transient.delete(time);
            return true;
        });
        metaWindow.delete(time);
    }

    /**
     * Prunes dead or already-unminimized windows and reports whether Show Desktop
     * currently has windows waiting to be restored on an upward swipe.
     *
     * @returns {boolean}
     */
    hasShowDesktopWindows() {
        const activeWorkspace = global.workspace_manager.get_active_workspace();
        const hasVisibleWindow = global.display
            .get_tab_list(Meta.TabList.NORMAL, activeWorkspace)
            .some(w => isSwitchableWindow(w) && !w.minimized);

        if (hasVisibleWindow) {
            this._desktopMinimizedWindows.clear();
            return false;
        }

        for (const win of [...this._desktopMinimizedWindows]) {
            if (!win || !win.get_compositor_private() || !win.minimized)
                this._desktopMinimizedWindows.delete(win);
        }

        return this._desktopMinimizedWindows.size > 0;
    }

    /**
     * Restores windows previously minimized by Show Desktop (Windows 10/11 3-finger up).
     *
     * @returns {boolean} True if at least one window was restored
     */
    restoreShowDesktop() {
        if (this._desktopMinimizedWindows.size === 0)
            return false;

        let restoredAny = false;
        let topWindow = null;

        // Restore in reverse minimization order so original top window regains focus
        for (const win of [...this._desktopMinimizedWindows].reverse()) {
            if (win && win.get_compositor_private() && win.minimized) {
                win.unminimize();
                restoredAny = true;
                if (!topWindow)
                    topWindow = win;
            }
        }

        this._desktopMinimizedWindows.clear();
        if (topWindow)
            topWindow.focus(global.get_current_time());

        return restoredAny;
    }

    /**
     * Toggles minimizing all normal windows on the active workspace (Windows-style Show Desktop)
     * or restoring the previously minimized set.
     */
    toggleShowDesktop() {
        const activeWorkspace = global.workspace_manager.get_active_workspace();
        const windows = global.display
            .get_tab_list(Meta.TabList.NORMAL, activeWorkspace)
            .filter(isSwitchableWindow);

        const visibleWindows = windows.filter(w => !w.minimized);

        if (visibleWindows.length > 0) {
            this._desktopMinimizedWindows.clear();
            for (const win of visibleWindows) {
                if (win.can_minimize()) {
                    this._desktopMinimizedWindows.add(win);
                    win.minimize();
                }
            }
        } else {
            this.restoreShowDesktop();
        }
    }

    destroy() {
        this._desktopMinimizedWindows.clear();
        this._windowTracker = null;
        this._settings = null;
    }
}
