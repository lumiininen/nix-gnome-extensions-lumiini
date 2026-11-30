import Clutter from 'gi://Clutter';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {SNAP_BAR_LAYOUTS, Timing} from './constants.js';
import {computeZoneRect} from './layoutMath.js';

const TMPL_W = 68;
const TMPL_H = 44;
const TMPL_GAP = 3;

function sameRect(a, b) {
    return a && b &&
        a.x === b.x && a.y === b.y &&
        a.width === b.width && a.height === b.height;
}

/**
 * Renders the translucent target-zone snap preview and the optional Windows 11-style
 * top-center drop-down Snap Layouts Bar during interactive window dragging.
 */
export class SnapOverlay {
    constructor() {
        this._previewVisible = false;
        this._previewRect = null;

        this._barVisible = false;
        this._barRect = null;
        this._activeBarZone = null;
        /** @type {Array<{actor: St.Widget, zone: object, siblings: object[], offsetX: number, offsetY: number, width: number, height: number}>} */
        this._barHitTargets = [];

        this._preview = new St.Widget({
            style_class: 'gwsnap-preview',
            reactive: false,
            visible: false,
            opacity: 0,
        });
        Main.layoutManager.uiGroup.add_child(this._preview);

        this._buildSnapBar();
    }

    _buildSnapBar() {
        this._barPanel = new St.BoxLayout({
            style_class: 'gwsnap-bar-panel',
            orientation: Clutter.Orientation.HORIZONTAL,
            reactive: false,
            visible: false,
            opacity: 0,
        });

        for (const layout of SNAP_BAR_LAYOUTS) {
            const tmpl = new St.Widget({
                style_class: 'gwsnap-bar-template',
                width: TMPL_W,
                height: TMPL_H,
                layout_manager: new Clutter.FixedLayout(),
                reactive: false,
            });

            const innerW = TMPL_W - TMPL_GAP * 2;
            const innerH = TMPL_H - TMPL_GAP * 2;

            for (const zone of layout.zones) {
                const zx = TMPL_GAP + Math.round(zone.x * innerW) + (zone.x > 0.01 ? 1 : 0);
                const zy = TMPL_GAP + Math.round(zone.y * innerH) + (zone.y > 0.01 ? 1 : 0);
                const zx2 = TMPL_GAP + Math.round((zone.x + zone.w) * innerW) - (zone.x + zone.w < 0.99 ? 1 : 0);
                const zy2 = TMPL_GAP + Math.round((zone.y + zone.h) * innerH) - (zone.y + zone.h < 0.99 ? 1 : 0);
                const zw = Math.max(6, zx2 - zx);
                const zh = Math.max(6, zy2 - zy);

                const zoneWidget = new St.Widget({
                    style_class: 'gwsnap-bar-zone',
                    reactive: false,
                });
                zoneWidget.set_position(zx, zy);
                zoneWidget.set_size(zw, zh);
                tmpl.add_child(zoneWidget);

                this._barHitTargets.push({
                    actor: zoneWidget,
                    zone,
                    siblings: layout.zones,
                });
            }

            this._barPanel.add_child(tmpl);
        }

        Main.layoutManager.uiGroup.add_child(this._barPanel);
    }

    showPreview(rect, initialStartRect = null, squareCorners = false) {
        if (!rect)
            return;

        if (squareCorners)
            this._preview.add_style_class_name('square');
        else
            this._preview.remove_style_class_name('square');

        if (this._previewVisible && sameRect(this._previewRect, rect))
            return;

        this._preview.remove_all_transitions();

        if (!this._previewVisible) {
            const start = initialStartRect || rect;
            this._preview.set_position(start.x, start.y);
            this._preview.set_size(start.width, start.height);
            this._preview.opacity = 0;
            this._preview.visible = true;
        }

        this._previewVisible = true;
        this._previewRect = {...rect};
        this._preview.ease({
            x: rect.x,
            y: rect.y,
            width: rect.width,
            height: rect.height,
            opacity: 255,
            duration: Timing.PREVIEW_ANIM_MS,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });
    }

    hidePreview() {
        if (!this._previewVisible)
            return;
        this._previewVisible = false;
        this._previewRect = null;
        this._preview.remove_all_transitions();
        this._preview.ease({
            opacity: 0,
            duration: Timing.PREVIEW_ANIM_MS,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete: () => {
                if (!this._previewVisible)
                    this._preview.visible = false;
            },
        });
    }

    get isBarVisible() {
        return this._barVisible;
    }

    showSnapBar(workArea) {
        const [, natW] = this._barPanel.get_preferred_width(-1);
        const [, natH] = this._barPanel.get_preferred_height(-1);
        const barW = Math.max(natW, SNAP_BAR_LAYOUTS.length * (TMPL_W + 10) + 14);
        const barH = Math.max(natH, TMPL_H + 20);

        const barX = Math.round(workArea.x + (workArea.width - barW) / 2);
        const barY = workArea.y + 8;

        this._barRect = {x: barX, y: barY, width: barW, height: barH};

        if (this._barVisible)
            return;

        this._barVisible = true;
        this._barPanel.remove_all_transitions();
        this._barPanel.set_position(barX, workArea.y - barH);
        this._barPanel.opacity = 0;
        this._barPanel.visible = true;
        this._barPanel.ease({
            x: barX,
            y: barY,
            opacity: 255,
            duration: Timing.BAR_ANIM_MS,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
        });
    }

    hideSnapBar() {
        this._setActiveBarZone(null);
        if (!this._barVisible)
            return;
        this._barVisible = false;
        const targetY = this._barRect ? this._barRect.y - this._barRect.height - 8 : -80;
        this._barRect = null;

        this._barPanel.remove_all_transitions();
        this._barPanel.ease({
            y: targetY,
            opacity: 0,
            duration: Timing.BAR_ANIM_MS,
            mode: Clutter.AnimationMode.EASE_IN_QUAD,
            onComplete: () => {
                if (!this._barVisible)
                    this._barPanel.visible = false;
            },
        });
    }

    isPointerInBarVicinity(px, py, workArea) {
        if (!this._barVisible || !this._barRect)
            return false;
        const pad = 28;
        const topBoundary = workArea.y;
        return (
            px >= this._barRect.x - pad &&
            px <= this._barRect.x + this._barRect.width + pad &&
            py >= topBoundary &&
            py <= this._barRect.y + this._barRect.height + pad
        );
    }

    /**
     * Hit-tests pointer coordinates against every mini-zone inside the Snap Layouts bar.
     *
     * @returns {{zone: object, siblings: object[], rect: object} | null}
     */
    hitTestBar(px, py, workArea, gap) {
        if (!this._barVisible || !this._barRect)
            return null;

        for (const target of this._barHitTargets) {
            const [ax, ay] = target.actor.get_transformed_position();
            const [aw, ah] = target.actor.get_transformed_size();
            if (px >= ax - 2 && px <= ax + aw + 2 && py >= ay - 2 && py <= ay + ah + 2) {
                this._setActiveBarZone(target.actor);
                return {
                    zone: target.zone,
                    siblings: target.siblings,
                    rect: computeZoneRect(target.zone, workArea, gap),
                };
            }
        }

        this._setActiveBarZone(null);
        return null;
    }

    _setActiveBarZone(actor) {
        if (this._activeBarZone === actor)
            return;
        this._activeBarZone?.remove_style_class_name('active');
        this._activeBarZone = actor;
        this._activeBarZone?.add_style_class_name('active');
    }

    hideImmediate() {
        this._previewVisible = false;
        this._previewRect = null;
        this._preview.remove_all_transitions();
        this._preview.opacity = 0;
        this._preview.visible = false;

        this._setActiveBarZone(null);
        this._barVisible = false;
        this._barRect = null;
        this._barPanel.remove_all_transitions();
        this._barPanel.opacity = 0;
        this._barPanel.visible = false;
    }

    hideAll() {
        this.hidePreview();
        this.hideSnapBar();
    }

    destroy() {
        this.hideAll();
        this._preview?.destroy();
        this._preview = null;
        this._barPanel?.destroy();
        this._barPanel = null;
        this._barHitTargets = [];
    }
}
