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

    const shortcutLabel = new Gtk.ShortcutLabel({
        accelerator: settings.get_strv(key)[0] || '',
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
 * Libadwaita Preferences UI for GWSnap (GNOME 50).
 */
export default class GwsnapPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();

        const page = new Adw.PreferencesPage({
            title: 'GWSnap',
            icon_name: 'view-grid-symbolic',
        });
        window.add(page);

        // --- Group 1: Snapping Features ---
        const featuresGroup = new Adw.PreferencesGroup({
            title: 'Snapping & Layout Behavior',
            description: 'Drag windows to screen edges/corners for halves & quarters, or use the top drop-down bar.',
        });
        page.add(featuresGroup);

        const snapBarRow = new Adw.SwitchRow({
            title: 'Top-Edge Snap Layouts Bar',
            subtitle: 'Drop down layout templates (halves, 3-pane, quarters, thirds) when dragging to top center',
        });
        settings.bind(SettingsKey.SHOW_SNAP_BAR, snapBarRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        featuresGroup.add(snapBarRow);

        const snapAssistRow = new Adw.SwitchRow({
            title: 'Snap Assist',
            subtitle: 'Offer remaining windows to fill open adjacent halves or quarters after snapping',
        });
        settings.bind(SettingsKey.SNAP_ASSIST, snapAssistRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        featuresGroup.add(snapAssistRow);

        const linkedResizeRow = new Adw.SwitchRow({
            title: 'Linked Border Resizing',
            subtitle: 'Dragging a shared border resizes adjacent snapped halves and quarters together',
        });
        settings.bind(SettingsKey.LINKED_RESIZING, linkedResizeRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        featuresGroup.add(linkedResizeRow);

        const squareTiledRow = new Adw.SwitchRow({
            title: 'Turn Off Rounded Corners When Tiled',
            subtitle: 'Disables compositor rounded-corner effects and preview rounding on snapped windows',
        });
        settings.bind(SettingsKey.SQUARE_TILED_WINDOWS, squareTiledRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        featuresGroup.add(squareTiledRow);

        const gapRow = new Adw.SpinRow({
            title: 'Window Gap (px)',
            subtitle: 'Space between snapped windows and screen edges (0 for seamless touching)',
            adjustment: new Gtk.Adjustment({
                lower: 0,
                upper: 24,
                step_increment: 2,
                page_increment: 4,
                value: settings.get_int(SettingsKey.WINDOW_GAP),
            }),
            digits: 0,
        });
        settings.bind(SettingsKey.WINDOW_GAP, gapRow, 'value', Gio.SettingsBindFlags.DEFAULT);
        featuresGroup.add(gapRow);

        const edgeThresholdRow = new Adw.SpinRow({
            title: 'Edge Trigger Distance (px)',
            subtitle: 'How close to monitor edges and corners dragging triggers a snap preview',
            adjustment: new Gtk.Adjustment({
                lower: 8,
                upper: 48,
                step_increment: 2,
                page_increment: 6,
                value: settings.get_int(SettingsKey.EDGE_THRESHOLD),
            }),
            digits: 0,
        });
        settings.bind(SettingsKey.EDGE_THRESHOLD, edgeThresholdRow, 'value', Gio.SettingsBindFlags.DEFAULT);
        featuresGroup.add(edgeThresholdRow);

        // --- Group 2: Keyboard Tiling ---
        const keysGroup = new Adw.PreferencesGroup({
            title: 'Keyboard Shortcuts',
        });
        page.add(keysGroup);

        const keyboardRow = new Adw.SwitchRow({
            title: 'Windows-Style Arrow Tiling',
            subtitle: 'Use Super+Left/Right/Up/Down to snap halves, quarters, maximize, and restore',
        });
        settings.bind(SettingsKey.KEYBOARD_TILING, keyboardRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        keysGroup.add(keyboardRow);

        keysGroup.add(createShortcutRow({
            window,
            settings,
            key: SettingsKey.SNAP_LEFT_SHORTCUT,
            title: 'Snap Left',
            subtitle: 'Snap left half, transition quarters, or move to monitor on the left',
        }));
        keysGroup.add(createShortcutRow({
            window,
            settings,
            key: SettingsKey.SNAP_RIGHT_SHORTCUT,
            title: 'Snap Right',
            subtitle: 'Snap right half, transition quarters, or move to monitor on the right',
        }));
        keysGroup.add(createShortcutRow({
            window,
            settings,
            key: SettingsKey.SNAP_UP_SHORTCUT,
            title: 'Snap Up / Maximize',
            subtitle: 'Move into upper quarter/half or maximize',
        }));
        keysGroup.add(createShortcutRow({
            window,
            settings,
            key: SettingsKey.SNAP_DOWN_SHORTCUT,
            title: 'Snap Down / Restore',
            subtitle: 'Move into lower quarter/half, unmaximize, or minimize',
        }));
    }
}
