import Meta from 'gi://Meta';
import Shell from 'gi://Shell';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {ClipboardManager} from './src/clipboardManager.js';
import {ClipboardPopup} from './src/clipboardPopup.js';
import {SettingsKey, TabId} from './src/constants.js';
import {PasteHelper} from './src/pasteHelper.js';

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

    disable() {
        Main.wm.removeKeybinding(SettingsKey.TOGGLE_CLIPBOARD_SHORTCUT);
        Main.wm.removeKeybinding(SettingsKey.TOGGLE_EMOJI_SHORTCUT);

        this._popup?.destroy();
        this._popup = null;

        this._clipboardManager?.destroy();
        this._clipboardManager = null;

        this._pasteHelper?.destroy();
        this._pasteHelper = null;

        this._settings = null;
    }
}
