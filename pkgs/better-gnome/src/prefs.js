import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';
import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {SettingsKey, ThreeFingerDownAction} from './src/constants.js';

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
                '3 fingers left/right opens the 2D Switcher, 3 fingers up opens Overview, and 4 fingers left/right switches workspaces.',
        });
        page.add(gestureGroup);

        const releaseRow = new Adw.SwitchRow({
            title: 'Activate Window on 3-Finger Release',
            subtitle:
                'Hold and scrub 3 fingers in 2D to activate on release; quick flick keeps switcher open for scrolling',
        });
        settings.bind(
            SettingsKey.RELEASE_TO_ACTIVATE,
            releaseRow,
            'active',
            Gio.SettingsBindFlags.DEFAULT
        );
        gestureGroup.add(releaseRow);

        const downActions = [
            {
                id: ThreeFingerDownAction.OVERVIEW,
                label: 'Show Overview (Workspace Thumbnails + Current Apps)',
            },
            {
                id: ThreeFingerDownAction.SHOW_DESKTOP,
                label: 'Show Desktop (Minimize / Restore Windows)',
            },
            {
                id: ThreeFingerDownAction.CLOSE_OVERVIEW_ONLY,
                label: 'Exit Overview Only',
            },
        ];
        const downStringList = new Gtk.StringList();
        for (const item of downActions)
            downStringList.append(item.label);

        const downActionRow = new Adw.ComboRow({
            title: '3-Finger Swipe Down on Desktop',
            subtitle: 'Action triggered when swiping 3 fingers down outside Overview',
            model: downStringList,
        });

        const currentDownAction = settings.get_string(SettingsKey.THREE_FINGER_DOWN_ACTION);
        const initialDownIdx = Math.max(
            0,
            downActions.findIndex(item => item.id === currentDownAction)
        );
        downActionRow.set_selected(initialDownIdx);
        downActionRow.connect('notify::selected', () => {
            const chosen = downActions[downActionRow.get_selected()];
            if (chosen)
                settings.set_string(SettingsKey.THREE_FINGER_DOWN_ACTION, chosen.id);
        });
        gestureGroup.add(downActionRow);

        const sensitivityRow = new Adw.SpinRow({
            title: '2D Scrub Sensitivity',
            subtitle: 'Speed multiplier for horizontal & vertical touchpad movement in the switcher',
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
