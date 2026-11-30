import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';

import {SettingsKey, Timing} from './constants.js';

const TERMINAL_WM_CLASSES = new Set([
    'ptyxis',
    'org.gnome.ptyxis',
    'gnome-terminal',
    'gnome-terminal-server',
    'org.gnome.terminal',
    'kgx',
    'org.gnome.console',
    'kitty',
    'alacritty',
    'org.wezfurlong.wezterm',
    'wezterm',
    'foot',
    'tilix',
    'terminator',
    'konsole',
    'com.mitchellh.ghostty',
    'ghostty',
    'xterm',
    'urxvt',
]);

/**
 * Injects Ctrl+V (or Ctrl+Shift+V for terminals) into the focused Wayland/X11 window
 * using Clutter.VirtualInputDevice after the popup returns focus.
 */
export class PasteHelper {
    /**
     * @param {import('gi://Gio').default.Settings} settings
     */
    constructor(settings) {
        this._settings = settings;
        this._virtualKeyboard = null;
        this._pasteTimeoutId = 0;
    }

    _ensureVirtualKeyboard() {
        if (!this._virtualKeyboard) {
            const seat = Clutter.get_default_backend().get_default_seat();
            this._virtualKeyboard = seat.create_virtual_device(
                Clutter.InputDeviceType.KEYBOARD_DEVICE
            );
        }
        return this._virtualKeyboard;
    }

    schedulePaste() {
        if (!this._settings.get_boolean(SettingsKey.AUTO_PASTE))
            return;

        this.cancelPending();

        const delayMs = Math.max(
            this._settings.get_int(SettingsKey.PASTE_DELAY_MS),
            Timing.FADE_OUT_MS + 25
        );
        this._pasteTimeoutId = GLib.timeout_add_once(
            GLib.PRIORITY_DEFAULT,
            delayMs,
            () => {
                this._pasteTimeoutId = 0;
                this._performPaste();
            }
        );
    }

    _isTerminalFocused() {
        const focusWin = global.display.focus_window;
        if (!focusWin)
            return false;
        const wmClass = (focusWin.get_wm_class() || '').toLowerCase();
        const wmInstance = (focusWin.get_wm_class_instance() || '').toLowerCase();
        return TERMINAL_WM_CLASSES.has(wmClass) || TERMINAL_WM_CLASSES.has(wmInstance);
    }

    _performPaste() {
        const pressedKeys = [];
        let vkbd = null;
        try {
            vkbd = this._ensureVirtualKeyboard();
            const useShift = this._isTerminalFocused();
            let t = GLib.get_monotonic_time();

            vkbd.notify_keyval(t, Clutter.KEY_Control_L, Clutter.KeyState.PRESSED);
            pressedKeys.push(Clutter.KEY_Control_L);
            t += 1000;

            if (useShift) {
                vkbd.notify_keyval(t, Clutter.KEY_Shift_L, Clutter.KeyState.PRESSED);
                pressedKeys.push(Clutter.KEY_Shift_L);
                t += 1000;
            }

            vkbd.notify_keyval(t, Clutter.KEY_v, Clutter.KeyState.PRESSED);
            pressedKeys.push(Clutter.KEY_v);
            t += 1000;
        } catch (e) {
            console.error(`GWClipb: auto-paste failed: ${e.message}`);
        } finally {
            if (vkbd && pressedKeys.length > 0) {
                let t = GLib.get_monotonic_time() + 1000;
                for (let i = pressedKeys.length - 1; i >= 0; i--) {
                    try {
                        vkbd.notify_keyval(t, pressedKeys[i], Clutter.KeyState.RELEASED);
                        t += 1000;
                    } catch {
                        // Ensure remaining modifiers still release
                    }
                }
            }
        }
    }

    cancelPending() {
        if (this._pasteTimeoutId) {
            GLib.source_remove(this._pasteTimeoutId);
            this._pasteTimeoutId = 0;
        }
    }

    destroy() {
        this.cancelPending();
        this._virtualKeyboard = null;
        this._settings = null;
    }
}
