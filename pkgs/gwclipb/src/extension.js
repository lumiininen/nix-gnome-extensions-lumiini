import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {ClipboardManager} from './src/clipboardManager.js';
import {ClipboardPopup} from './src/clipboardPopup.js';
import {SettingsKey, TabId} from './src/constants.js';
import {PasteHelper} from './src/pasteHelper.js';

const SHELL_KEYBINDINGS_SCHEMA = 'org.gnome.shell.keybindings';
const CONFLICTING_SHELL_KEYS = [
    'toggle-message-tray',
    'toggle-quick-settings',
    'focus-active-notification',
];

/**
 * GWClipb — Windows 11-inspired Clipboard History, Emoji & Special Characters
 * extension styled in GTK4/Adwaita Dark for GNOME Shell 50.
 */
export default class GwclipbExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._pasteHelper = new PasteHelper(this._settings);
        this._clipboardManager = new ClipboardManager(this._settings);
        this._clipboardManager.enable();

        this._popup = new ClipboardPopup({
            settings: this._settings,
            clipboardManager: this._clipboardManager,
            pasteHelper: this._pasteHelper,
        });

        this._shortcutChangeIds = [
            this._settings.connect(`changed::${SettingsKey.TOGGLE_CLIPBOARD_SHORTCUT}`, () => {
                this._bindShortcuts();
            }),
            this._settings.connect(`changed::${SettingsKey.TOGGLE_EMOJI_SHORTCUT}`, () => {
                this._bindShortcuts();
            }),
        ];

        this._bindShortcuts();

        // Re-claim shortcut on idle after startup in case Shell's built-in panel
        // registered Super+V (toggle-message-tray) earlier during boot.
        this._reclaimIdleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._reclaimIdleId = 0;
            if (this._settings)
                this._bindShortcuts();
            return GLib.SOURCE_REMOVE;
        });
    }

    _clearConflictingShellShortcuts() {
        const claimed = new Set([
            ...this._settings.get_strv(SettingsKey.TOGGLE_CLIPBOARD_SHORTCUT),
            ...this._settings.get_strv(SettingsKey.TOGGLE_EMOJI_SHORTCUT),
        ].map(s => s.toLowerCase()));

        if (claimed.size === 0)
            return;

        try {
            const shellBindings = new Gio.Settings({schema_id: SHELL_KEYBINDINGS_SCHEMA});
            for (const key of CONFLICTING_SHELL_KEYS) {
                const current = shellBindings.get_strv(key);
                const filtered = current.filter(accel => !claimed.has(accel.toLowerCase()));
                if (filtered.length !== current.length)
                    shellBindings.set_strv(key, filtered);
            }
        } catch (e) {
            console.warn(`GWClipb: could not clear conflicting shell keybindings: ${e.message}`);
        }
    }

    _bindShortcuts() {
        this._unbindShortcuts();
        this._clearConflictingShellShortcuts();

        Main.wm.addKeybinding(
            SettingsKey.TOGGLE_CLIPBOARD_SHORTCUT,
            this._settings,
            Meta.KeyBindingFlags.IGNORE_AUTOREPEAT,
            Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW,
            () => this._popup.toggle(TabId.CLIPBOARD)
        );

        Main.wm.addKeybinding(
            SettingsKey.TOGGLE_EMOJI_SHORTCUT,
            this._settings,
            Meta.KeyBindingFlags.IGNORE_AUTOREPEAT,
            Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW,
            () => this._popup.toggle(TabId.EMOJI)
        );
    }

    _unbindShortcuts() {
        try {
            Main.wm.removeKeybinding(SettingsKey.TOGGLE_CLIPBOARD_SHORTCUT);
        } catch {
            // Keybinding may not yet be registered
        }
        try {
            Main.wm.removeKeybinding(SettingsKey.TOGGLE_EMOJI_SHORTCUT);
        } catch {
            // Keybinding may not yet be registered
        }
    }

    disable() {
        if (this._reclaimIdleId) {
            GLib.source_remove(this._reclaimIdleId);
            this._reclaimIdleId = 0;
        }

        if (this._shortcutChangeIds && this._settings) {
            for (const id of this._shortcutChangeIds)
                this._settings.disconnect(id);
            this._shortcutChangeIds = [];
        }

        this._unbindShortcuts();

        this._popup?.destroy();
        this._popup = null;

        this._clipboardManager?.destroy();
        this._clipboardManager = null;

        this._pasteHelper?.destroy();
        this._pasteHelper = null;

        this._settings = null;
    }
}
