import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {Timing} from './constants.js';
import {isSnappableWindow} from './layoutMath.js';

/**
 * Optional Snap Assist picker shown in an open companion half/quarter right
 * after snapping a window, allowing one-click placement of another window.
 */
export const SnapAssistPopup = GObject.registerClass(
class SnapAssistPopup extends St.Widget {
    _init({snapManager}) {
        super._init({
            style_class: 'gwsnap-assist-backdrop',
            reactive: true,
            can_focus: true,
            visible: false,
            opacity: 0,
            layout_manager: new Clutter.FixedLayout(),
        });

        this._snapManager = snapManager;
        this._windowTracker = Shell.WindowTracker.get_default();
        this._isOpen = false;
        this._hasModal = false;
        this._modalGrab = null;
        this._targetZone = null;
        this._targetMonitorIndex = 0;
        this._cards = [];
        this._selectedIndex = -1;

        this._panel = new St.BoxLayout({
            style_class: 'gwsnap-assist-panel',
            orientation: Clutter.Orientation.VERTICAL,
            reactive: true,
        });
        this._panel.connect('button-press-event', () => Clutter.EVENT_STOP);
        this._panel.connect('button-release-event', () => Clutter.EVENT_STOP);
        this.add_child(this._panel);

        this._titleLabel = new St.Label({
            style_class: 'gwsnap-assist-title',
            text: 'Snap another window here',
        });
        this._panel.add_child(this._titleLabel);

        this._grid = new St.BoxLayout({
            style_class: 'gwsnap-assist-grid',
            orientation: Clutter.Orientation.VERTICAL,
        });
        this._panel.add_child(this._grid);

        this.connect('button-press-event', () => {
            this.close();
            return Clutter.EVENT_STOP;
        });

        this.connect('key-press-event', (_a, event) => {
            if (!this._isOpen)
                return Clutter.EVENT_PROPAGATE;
            const symbol = event.get_key_symbol();
            if (symbol === Clutter.KEY_Escape) {
                this.close();
                return Clutter.EVENT_STOP;
            }
            if (symbol === Clutter.KEY_Return || symbol === Clutter.KEY_KP_Enter) {
                this._cards[this._selectedIndex]?.activate?.();
                return Clutter.EVENT_STOP;
            }
            if (symbol === Clutter.KEY_Right || symbol === Clutter.KEY_Down || symbol === Clutter.KEY_Tab) {
                this._selectIndex((this._selectedIndex + 1) % Math.max(1, this._cards.length));
                return Clutter.EVENT_STOP;
            }
            if (symbol === Clutter.KEY_Left || symbol === Clutter.KEY_Up || symbol === Clutter.KEY_ISO_Left_Tab) {
                const len = Math.max(1, this._cards.length);
                this._selectIndex((this._selectedIndex - 1 + len) % len);
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        });

        Main.layoutManager.connectObject(
            'system-modal-opened',
            () => this.close(),
            this
        );

        Main.layoutManager.uiGroup.add_child(this);
    }

    open({snappedWindow, targetZone, targetRect, monitorIndex}) {
        const workspace = snappedWindow.get_workspace();
        const candidates = global.display
            .get_tab_list(Meta.TabList.NORMAL, workspace)
            .filter(w => w !== snappedWindow && isSnappableWindow(w) && w.get_compositor_private())
            .slice(0, 6);

        if (candidates.length === 0)
            return false;

        this._targetZone = targetZone;
        this._targetMonitorIndex = monitorIndex;
        this._cards = [];
        this._selectedIndex = -1;
        this._grid.destroy_all_children();

        const monitor = Main.layoutManager.monitors[monitorIndex] || Main.layoutManager.primaryMonitor;
        this.set_position(monitor.x, monitor.y);
        this.set_size(monitor.width, monitor.height);

        const maxPanelW = Math.min(460, Math.max(240, targetRect.width - 28));
        const maxPanelH = Math.min(420, Math.max(180, targetRect.height - 28));
        const cols = maxPanelW >= 340 && candidates.length > 1 ? 2 : 1;
        const cardW = Math.floor((maxPanelW - 36 - (cols - 1) * 10) / cols);
        const thumbW = Math.max(100, cardW - 16);
        const thumbH = Math.max(66, Math.min(110, Math.round(thumbW * 0.56)));

        for (let i = 0; i < candidates.length; i += cols) {
            const row = new St.BoxLayout({
                orientation: Clutter.Orientation.HORIZONTAL,
                style_class: 'gwsnap-assist-grid',
            });
            for (const win of candidates.slice(i, i + cols)) {
                const idx = this._cards.length;
                const entry = this._createWindowCard(win, cardW, thumbW, thumbH, idx);
                this._cards.push(entry);
                row.add_child(entry.card);
            }
            this._grid.add_child(row);
        }
        this._selectIndex(0);

        const panelW = maxPanelW;
        const rows = Math.ceil(candidates.length / cols);
        const panelH = Math.min(maxPanelH, rows * (thumbH + 56) + 56);
        const relX = targetRect.x - monitor.x + Math.round((targetRect.width - panelW) / 2);
        const relY = targetRect.y - monitor.y + Math.round((targetRect.height - panelH) / 2);

        this._panel.set_size(panelW, panelH);
        this._panel.set_position(
            Math.max(12, Math.min(monitor.width - panelW - 12, relX)),
            Math.max(12, Math.min(monitor.height - panelH - 12, relY))
        );

        this._isOpen = true;
        this.reactive = true;
        this.visible = true;

        if (!this._hasModal) {
            const grab = Main.pushModal(this, {actionMode: Shell.ActionMode.NONE});
            if (grab) {
                this._modalGrab = grab;
                this._hasModal = true;
            }
            this.grab_key_focus();
        }

        this.remove_all_transitions();
        this.ease({
            opacity: 255,
            duration: Timing.SNAP_ASSIST_FADE_MS,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });
        return true;
    }

    _selectIndex(idx) {
        if (this._cards.length === 0)
            return;
        const clamped = Math.max(0, Math.min(this._cards.length - 1, idx));
        if (this._selectedIndex >= 0 && this._selectedIndex !== clamped)
            this._cards[this._selectedIndex]?.card.remove_style_class_name('selected');
        this._selectedIndex = clamped;
        this._cards[clamped]?.card.add_style_class_name('selected');
    }

    _createWindowCard(win, cardW, thumbW, thumbH, idx) {
        const card = new St.BoxLayout({
            style_class: 'gwsnap-assist-card',
            orientation: Clutter.Orientation.VERTICAL,
            width: cardW,
            reactive: true,
            track_hover: true,
        });

        const app = this._windowTracker.get_window_app(win);
        const header = new St.BoxLayout({
            style_class: 'gwsnap-assist-card-header',
            orientation: Clutter.Orientation.HORIZONTAL,
            x_expand: true,
        });
        const icon = app
            ? app.create_icon_texture(15)
            : new St.Icon({icon_name: 'application-x-executable-symbolic', icon_size: 15});
        const title = new St.Label({
            style_class: 'gwsnap-assist-card-label',
            text: win.get_title() || app?.get_name() || 'Window',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        title.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        header.add_child(icon);
        header.add_child(title);
        card.add_child(header);

        const actor = win.get_compositor_private();
        const thumbBin = new St.Bin({
            style_class: 'gwsnap-assist-thumb',
            width: thumbW,
            height: thumbH,
            x_align: Clutter.ActorAlign.CENTER,
        });
        if (actor) {
            const [aw, ah] = actor.get_size();
            const scale = Math.min(thumbW / Math.max(1, aw), thumbH / Math.max(1, ah));
            const sw = Math.max(1, Math.round(aw * scale));
            const sh = Math.max(1, Math.round(ah * scale));
            const clone = new Clutter.Clone({source: actor, width: sw, height: sh, reactive: false});
            let liveActor = actor;
            let destroyId = liveActor.connect('destroy', () => {
                clone.source = null;
                destroyId = 0;
                liveActor = null;
            });
            card.connect('destroy', () => {
                if (destroyId && liveActor) {
                    try {
                        liveActor.disconnect(destroyId);
                    } catch {
                        // Actor already disposed
                    }
                    destroyId = 0;
                    liveActor = null;
                }
            });
            thumbBin.set_child(clone);
        }
        card.add_child(thumbBin);

        const activate = () => {
            const zone = this._targetZone;
            const mon = this._targetMonitorIndex;
            this.close();
            if (zone && win.get_compositor_private()) {
                this._snapManager.snapWindow(win, zone, mon);
                Main.activateWindow(win, global.get_current_time());
            }
        };

        let pressed = false;
        card.connect('button-press-event', (_a, ev) => {
            if (ev.get_button() === Clutter.BUTTON_PRIMARY)
                pressed = true;
            return Clutter.EVENT_STOP;
        });
        card.connect('button-release-event', (_a, ev) => {
            const was = pressed;
            pressed = false;
            if (was && ev.get_button() === Clutter.BUTTON_PRIMARY)
                activate();
            return Clutter.EVENT_STOP;
        });
        card.connect('notify::hover', () => {
            if (card.hover)
                this._selectIndex(idx);
        });
        card.connect('leave-event', () => {
            pressed = false;
            return Clutter.EVENT_PROPAGATE;
        });

        return {card, activate};
    }

    close() {
        if (!this._isOpen)
            return;
        this._isOpen = false;
        this.reactive = false;
        this._cards = [];
        this._selectedIndex = -1;
        this._releaseModal();
        this.remove_all_transitions();
        this.ease({
            opacity: 0,
            duration: Timing.SNAP_ASSIST_FADE_MS,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete: () => {
                if (!this._isOpen) {
                    this.visible = false;
                    this._grid.destroy_all_children();
                }
            },
        });
    }

    _releaseModal() {
        if (!this._hasModal)
            return;
        try {
            if (this._modalGrab)
                Main.popModal(this._modalGrab);
            else
                Main.popModal(this);
        } catch {
            // Modal stack may already be popped
        }
        this._modalGrab = null;
        this._hasModal = false;
    }

    destroy() {
        this._isOpen = false;
        Main.layoutManager.disconnectObject(this);
        this._releaseModal();
        this._grid?.destroy_all_children();
        this._windowTracker = null;
        this._snapManager = null;
        super.destroy();
    }
});
