import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

import {AppSwitcherPopup} from './src/appSwitcherPopup.js';
import {GestureController} from './src/gestureController.js';
import {WindowManager} from './src/windowManager.js';

/**
 * Better GNOME Gestures & 2D Switcher Extension entry point for GNOME Shell 50.
 */
export default class BetterGnomeExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._windowManager = new WindowManager(this._settings);

        this._appSwitcher = new AppSwitcherPopup({
            settings: this._settings,
            windowManager: this._windowManager,
            onClosed: () => {
                this._gestureController?.onSwitcherClosed();
            },
        });

        this._gestureController = new GestureController({
            settings: this._settings,
            windowManager: this._windowManager,
            appSwitcher: this._appSwitcher,
        });
        this._gestureController.enable();
    }

    disable() {
        this._gestureController?.disable();
        this._gestureController = null;

        this._appSwitcher?.destroy();
        this._appSwitcher = null;

        this._windowManager?.destroy();
        this._windowManager = null;

        this._settings = null;
    }
}
