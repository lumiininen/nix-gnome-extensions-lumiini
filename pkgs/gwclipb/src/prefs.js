import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';
import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {SettingsKey} from './src/constants.js';

function createShortcutRow({window, settings, key, title, subtitle}) {
    const row = new Adw.ActionRow({
        title,
        subtitle,
        activatable: true,
    });

    const current = settings.get_strv(key)[0] || '';
    const shortcutLabel = new Gtk.ShortcutLabel({
        accelerator: current,
        disabled_text: 'Disabled',
        valign: Gtk.Align.CENTER,
    });
    row.add_suffix(shortcutLabel);

    settings.connect(`changed::${key}`, () => {
        shortcutLabel.set_accelerator(settings.get_strv(key)[0] || '');
    });

    row.connect('activated', () => {
        const dialog = new Adw.MessageDialog({
            transient_for: window,
            modal: true,
            heading: `Set ${title}`,
            body: 'Press the new key combination (Esc to cancel, BackSpace to clear).',
        });
        dialog.add_response('cancel', 'Cancel');

        const controller = new Gtk.EventControllerKey();
        controller.connect('key-pressed', (_ctrl, keyval, _keycode, state) => {
            const mask = state & Gtk.accelerator_get_default_mod_mask();
            if (keyval === Gdk.KEY_Escape) {
                dialog.close();
                return Gdk.EVENT_STOP;
            }
            if (keyval === Gdk.KEY_BackSpace && mask === 0) {
                settings.set_strv(key, []);
                dialog.close();
                return Gdk.EVENT_STOP;
            }
            if (Gtk.accelerator_valid(keyval, mask)) {
                const accel = Gtk.accelerator_name(keyval, mask);
                settings.set_strv(key, [accel]);
                dialog.close();
                return Gdk.EVENT_STOP;
            }
            return Gdk.EVENT_PROPAGATE;
        });
        dialog.add_controller(controller);
        dialog.present();
    });

    return row;
}

/**
 * Libadwaita Preferences UI for GWClipb (GNOME 50).
 */
export default class GwclipbPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();

        const page = new Adw.PreferencesPage({
            title: 'GWClipb',
            icon_name: 'edit-paste-symbolic',
        });
        window.add(page);

        // --- Group 1: Shortcuts ---
        const shortcutGroup = new Adw.PreferencesGroup({
            title: 'Keyboard Shortcuts',
            description: 'Click a row to bind a custom shortcut (Windows defaults: Super+V and Super+.).',
        });
        page.add(shortcutGroup);

        shortcutGroup.add(createShortcutRow({
            window,
            settings,
            key: SettingsKey.TOGGLE_CLIPBOARD_SHORTCUT,
            title: 'Open Clipboard History',
            subtitle: 'Opens GWClipb directly on the Clipboard tab',
        }));

        shortcutGroup.add(createShortcutRow({
            window,
            settings,
            key: SettingsKey.TOGGLE_EMOJI_SHORTCUT,
            title: 'Open Emoji & Symbols',
            subtitle: 'Opens GWClipb directly on the Emoji tab',
        }));

        // --- Group 2: Behavior & Storage ---
        const behaviorGroup = new Adw.PreferencesGroup({
            title: 'Behavior & Storage',
        });
        page.add(behaviorGroup);

        const captureEnabledRow = new Adw.SwitchRow({
            title: 'Capture Clipboard History',
            subtitle: 'Record copied text and images automatically (can also be toggled in the popup)',
        });
        settings.bind(SettingsKey.CAPTURE_ENABLED, captureEnabledRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        behaviorGroup.add(captureEnabledRow);

        const autoPasteRow = new Adw.SwitchRow({
            title: 'Auto-Paste on Select',
            subtitle: 'Automatically inject Ctrl+V (or Ctrl+Shift+V in terminals) after picking an item',
        });
        settings.bind(SettingsKey.AUTO_PASTE, autoPasteRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        behaviorGroup.add(autoPasteRow);

        const pasteDelayRow = new Adw.SpinRow({
            title: 'Auto-Paste Delay (ms)',
            subtitle: 'Wait time after closing popup so the target window regains focus',
            adjustment: new Gtk.Adjustment({
                lower: 20,
                upper: 300,
                step_increment: 10,
                page_increment: 30,
                value: settings.get_int(SettingsKey.PASTE_DELAY_MS),
            }),
            digits: 0,
        });
        settings.bind(SettingsKey.PASTE_DELAY_MS, pasteDelayRow, 'value', Gio.SettingsBindFlags.DEFAULT);
        behaviorGroup.add(pasteDelayRow);

        const captureImagesRow = new Adw.SwitchRow({
            title: 'Save Copied Images',
            subtitle: 'Persist copied PNG/JPEG/WebP images and show previews',
        });
        settings.bind(SettingsKey.CAPTURE_IMAGES, captureImagesRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        behaviorGroup.add(captureImagesRow);

        const ignorePasswordsRow = new Adw.SwitchRow({
            title: 'Ignore Password Manager Secrets',
            subtitle: 'Skip entries marked with x-kde-passwordManagerHint',
        });
        settings.bind(SettingsKey.IGNORE_PASSWORDS, ignorePasswordsRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        behaviorGroup.add(ignorePasswordsRow);

        const popupAtCursorRow = new Adw.SwitchRow({
            title: 'Position Near Text Box / Cursor',
            subtitle: 'Open beside the active text caret or pointer (Windows 11 style) instead of screen center',
        });
        settings.bind(SettingsKey.POPUP_AT_CURSOR, popupAtCursorRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        behaviorGroup.add(popupAtCursorRow);

        const maxHistoryRow = new Adw.SpinRow({
            title: 'Max History Items',
            subtitle: 'Maximum unpinned items retained (pinned items are always preserved)',
            adjustment: new Gtk.Adjustment({
                lower: 10,
                upper: 200,
                step_increment: 5,
                page_increment: 20,
                value: settings.get_int(SettingsKey.MAX_HISTORY),
            }),
            digits: 0,
        });
        settings.bind(SettingsKey.MAX_HISTORY, maxHistoryRow, 'value', Gio.SettingsBindFlags.DEFAULT);
        behaviorGroup.add(maxHistoryRow);
    }
}
