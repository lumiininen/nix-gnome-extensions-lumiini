import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';
import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {SettingsKey, ThreeFingerVerticalAction} from './src/constants.js';

function createActionComboRow({settings, key, title, subtitle, actions}) {
    const stringList = new Gtk.StringList();
    for (const item of actions)
        stringList.append(item.label);

    const row = new Adw.ComboRow({
        title,
        subtitle,
        model: stringList,
    });

    const currentAction = settings.get_string(key);
    const initialIdx = Math.max(
        0,
        actions.findIndex(item => item.id === currentAction)
    );
    row.set_selected(initialIdx);
    row.connect('notify::selected', () => {
        const chosen = actions[row.get_selected()];
        if (chosen)
            settings.set_string(key, chosen.id);
    });

    return row;
}

/**
 * Libadwaita Preferences UI for Better GNOME (GNOME 50).
 */
export default class BetterGnomePreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();

        const page = new Adw.PreferencesPage({
            title: 'Gestures & Switcher',
            icon_name: 'input-touchpad-symbolic',
        });
        window.add(page);

        // --- Group 1: Touchpad Gesture Behavior ---
        const gestureGroup = new Adw.PreferencesGroup({
            title: 'Touchpad Gestures',
            description:
                '3 fingers left/right opens the 2D Switcher, 3 fingers up/down are configurable below, and 4 fingers left/right switches workspaces.',
        });
        page.add(gestureGroup);

        const releaseRow = new Adw.SwitchRow({
            title: 'Switch Window on 3-Finger Release',
            subtitle:
                'Windows 10/11 style: lift 3 fingers to switch immediately (turn off to keep switcher open)',
        });
        settings.bind(
            SettingsKey.RELEASE_TO_ACTIVATE,
            releaseRow,
            'active',
            Gio.SettingsBindFlags.DEFAULT
        );
        gestureGroup.add(releaseRow);

        const upActionRow = createActionComboRow({
            settings,
            key: SettingsKey.THREE_FINGER_UP_ACTION,
            title: '3-Finger Swipe Up',
            subtitle: 'Action triggered when swiping 3 fingers up',
            actions: [
                {
                    id: ThreeFingerVerticalAction.OVERVIEW,
                    label: 'Show Overview (Restores Show Desktop first if minimized)',
                },
                {
                    id: ThreeFingerVerticalAction.APP_SWITCHER,
                    label: 'Open 2D App Switcher',
                },
                {
                    id: ThreeFingerVerticalAction.SHOW_DESKTOP,
                    label: 'Show Desktop (Minimize / Restore Windows)',
                },
                {
                    id: ThreeFingerVerticalAction.DISABLED,
                    label: 'Disabled',
                },
            ],
        });
        gestureGroup.add(upActionRow);

        const downActionRow = createActionComboRow({
            settings,
            key: SettingsKey.THREE_FINGER_DOWN_ACTION,
            title: '3-Finger Swipe Down',
            subtitle: 'Action triggered when swiping 3 fingers down',
            actions: [
                {
                    id: ThreeFingerVerticalAction.SHOW_DESKTOP,
                    label: 'Show Desktop (Minimize / Restore Windows)',
                },
                {
                    id: ThreeFingerVerticalAction.OVERVIEW,
                    label: 'Show Overview (Workspace Thumbnails + Current Apps)',
                },
                {
                    id: ThreeFingerVerticalAction.APP_SWITCHER,
                    label: 'Open 2D App Switcher',
                },
                {
                    id: ThreeFingerVerticalAction.CLOSE_OVERVIEW_ONLY,
                    label: 'Exit Overview Only',
                },
                {
                    id: ThreeFingerVerticalAction.DISABLED,
                    label: 'Disabled',
                },
            ],
        });
        gestureGroup.add(downActionRow);

        const sensitivityRow = new Adw.SpinRow({
            title: '2D Scrub Sensitivity',
            subtitle: 'Speed multiplier for 2D touchpad movement inside the switcher',
            adjustment: new Gtk.Adjustment({
                lower: 0.3,
                upper: 3.0,
                step_increment: 0.1,
                page_increment: 0.5,
                value: settings.get_double(SettingsKey.SWIPE_SENSITIVITY),
            }),
            digits: 1,
        });
        settings.bind(
            SettingsKey.SWIPE_SENSITIVITY,
            sensitivityRow,
            'value',
            Gio.SettingsBindFlags.DEFAULT
        );
        gestureGroup.add(sensitivityRow);

        // --- Group 2: 2D Thumbnail App Switcher Layout ---
        const switcherGroup = new Adw.PreferencesGroup({
            title: '2D Thumbnail App Switcher',
            description:
                'Configure the multi-row 2D scrollable window grid and thumbnail dimensions.',
        });
        page.add(switcherGroup);

        const currentWsRow = new Adw.SwitchRow({
            title: 'Current Workspace Windows Only',
            subtitle: 'Only include windows from the active workspace in the 3-finger switcher',
        });
        settings.bind(
            SettingsKey.CURRENT_WORKSPACE_ONLY,
            currentWsRow,
            'active',
            Gio.SettingsBindFlags.DEFAULT
        );
        switcherGroup.add(currentWsRow);

        const maxColsRow = new Adw.SpinRow({
            title: 'Columns per Row',
            subtitle: 'Number of window cards per horizontal row in the 2D grid',
            adjustment: new Gtk.Adjustment({
                lower: 2,
                upper: 6,
                step_increment: 1,
                page_increment: 1,
                value: settings.get_int(SettingsKey.MAX_COLUMNS_PER_ROW),
            }),
            digits: 0,
        });
        settings.bind(
            SettingsKey.MAX_COLUMNS_PER_ROW,
            maxColsRow,
            'value',
            Gio.SettingsBindFlags.DEFAULT
        );
        switcherGroup.add(maxColsRow);

        const thumbHeightRow = new Adw.SpinRow({
            title: 'Thumbnail Height (px)',
            subtitle: 'Height of live window thumbnails (widths scale proportionally)',
            adjustment: new Gtk.Adjustment({
                lower: 140,
                upper: 420,
                step_increment: 10,
                page_increment: 40,
                value: settings.get_int(SettingsKey.THUMBNAIL_ROW_HEIGHT),
            }),
            digits: 0,
        });
        settings.bind(
            SettingsKey.THUMBNAIL_ROW_HEIGHT,
            thumbHeightRow,
            'value',
            Gio.SettingsBindFlags.DEFAULT
        );
        switcherGroup.add(thumbHeightRow);

        const altTabRow = new Adw.SwitchRow({
            title: 'Use 2D Thumbnail Switcher for Alt+Tab',
            subtitle: 'Open this 2D switcher with Alt+Tab and activate on Alt release',
        });
        settings.bind(
            SettingsKey.OVERRIDE_ALT_TAB,
            altTabRow,
            'active',
            Gio.SettingsBindFlags.DEFAULT
        );
        switcherGroup.add(altTabRow);
    }
}
