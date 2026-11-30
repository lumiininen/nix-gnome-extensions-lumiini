import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import Graphene from 'gi://Graphene';
import Pango from 'gi://Pango';
import St from 'gi://St';

import {LayoutMetrics, Timing} from './constants.js';

/**
 * A single window preview card in the 2D App Switcher grid.
 * Renders a sleek Windows 10/11-style top label ([App Icon] [Title] [Hover-only Close])
 * above a crisp live Clutter.Clone window thumbnail.
 */
export const WindowCard = GObject.registerClass(
class WindowCard extends St.BoxLayout {
    /**
     * @param {object} params
     * @param {import('gi://Meta').default.Window} params.metaWindow
     * @param {import('gi://Shell').default.App | null} params.app
     * @param {number} params.thumbnailHeight
     * @param {(card: WindowCard) => void} params.onActivate
     * @param {(card: WindowCard) => void} params.onHover
     * @param {(card: WindowCard) => void} params.onClose
     */
    _init({metaWindow, app, thumbnailHeight, onActivate, onHover, onClose}) {
        super._init({
            style_class: 'bg-switcher-card',
            orientation: Clutter.Orientation.VERTICAL,
            reactive: true,
            can_focus: true,
            track_hover: true,
            x_expand: false,
            y_expand: false,
            pivot_point: new Graphene.Point({x: 0.5, y: 0.5}),
        });

        this.metaWindow = metaWindow;
        this.app = app;
        this._thumbnailHeight = thumbnailHeight;
        this._onActivate = onActivate;
        this._onHover = onHover;
        this._onClose = onClose;
        this._selected = false;
        this._rowIndex = 0;
        this._colIndex = 0;
        this._titleChangedId = 0;
        this._windowActor = null;
        this._actorDestroyId = 0;

        const frameRect = metaWindow.get_frame_rect();
        const rawAspect =
            frameRect.height > 0 ? frameRect.width / frameRect.height : 16 / 10;
        this._thumbWidth = Math.round(
            Math.max(
                LayoutMetrics.CARD_MIN_WIDTH,
                Math.min(LayoutMetrics.CARD_MAX_WIDTH, thumbnailHeight * rawAspect)
            )
        );
        // Reserve 2.5px border + 4px padding on each side (13px, rounded to 14) and 4px spacing
        this.cardWidth = this._thumbWidth + 14;
        this.cardHeight = thumbnailHeight + LayoutMetrics.CARD_HEADER_HEIGHT + 18;

        this.set_size(this.cardWidth, this.cardHeight);

        this._buildUI(frameRect);
        this._bindSignals();
    }

    _buildUI(frameRect) {
        this._cardBox = new St.BoxLayout({
            style_class: 'bg-switcher-card-box',
            orientation: Clutter.Orientation.VERTICAL,
            clip_to_allocation: true,
            x_expand: true,
            y_expand: true,
        });
        this.add_child(this._cardBox);

        // Sleek header bar: [16px App Icon] [Window Title] [Hover-only Close Button]
        this._headerBox = new St.BoxLayout({
            style_class: 'bg-switcher-card-header',
            orientation: Clutter.Orientation.HORIZONTAL,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
            height: LayoutMetrics.CARD_HEADER_HEIGHT,
        });

        const iconActor = this.app
            ? this.app.create_icon_texture(16)
            : new St.Icon({
                icon_name: 'application-x-executable-symbolic',
                icon_size: 16,
            });
        iconActor.add_style_class_name('bg-switcher-card-icon');
        this._headerBox.add_child(iconActor);

        const titleText =
            this.metaWindow.get_title() ||
            (this.app ? this.app.get_name() : 'Window');
        this._titleLabel = new St.Label({
            style_class: 'bg-switcher-card-title',
            text: titleText,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._titleLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        this._headerBox.add_child(this._titleLabel);

        this._closeButton = new St.Bin({
            style_class: 'bg-switcher-card-close',
            child: new St.Icon({
                icon_name: 'window-close-symbolic',
                icon_size: 13,
            }),
            y_align: Clutter.ActorAlign.CENTER,
            reactive: true,
            track_hover: true,
            can_focus: false,
            opacity: 0,
        });
        this._headerBox.add_child(this._closeButton);

        this._cardBox.add_child(this._headerBox);

        // Live Window Thumbnail Body
        this._thumbnailBin = new St.Widget({
            style_class: 'bg-switcher-card-thumbnail',
            layout_manager: new Clutter.BinLayout(),
            x_expand: true,
            y_expand: true,
            clip_to_allocation: true,
            width: this._thumbWidth,
            height: this._thumbnailHeight,
        });

        const cloneActor = this._createWindowClone(frameRect);
        this._thumbnailBin.add_child(cloneActor);
        this._cardBox.add_child(this._thumbnailBin);
    }

    /**
     * Creates a proportionally scaled Clutter.Clone of the window's compositor actor,
     * falling back to an application icon badge if the window texture is unavailable.
     *
     * @param {import('gi://Mtk').default.Rectangle} frameRect
     * @returns {Clutter.Actor}
     */
    _createWindowClone(frameRect) {
        const windowActor = this.metaWindow.get_compositor_private();

        if (windowActor && frameRect.width > 0 && frameRect.height > 0) {
            const [actorW, actorH] = windowActor.get_size();
            const sourceW = actorW > 0 ? actorW : frameRect.width;
            const sourceH = actorH > 0 ? actorH : frameRect.height;

            const scaleX = this._thumbWidth / sourceW;
            const scaleY = this._thumbnailHeight / sourceH;
            const scale = Math.min(scaleX, scaleY);

            const scaledW = Math.round(sourceW * scale);
            const scaledH = Math.round(sourceH * scale);

            const cloneHolder = new St.Widget({
                layout_manager: new Clutter.FixedLayout(),
                width: scaledW,
                height: scaledH,
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.CENTER,
            });

            const clone = new Clutter.Clone({
                source: windowActor,
                width: scaledW,
                height: scaledH,
                reactive: false,
            });

            this._windowActor = windowActor;
            this._actorDestroyId = windowActor.connect('destroy', () => {
                clone.source = null;
                this._actorDestroyId = 0;
                this._windowActor = null;
            });

            cloneHolder.add_child(clone);
            return cloneHolder;
        }

        return this._createFallbackIcon();
    }

    _createFallbackIcon() {
        const fallbackBox = new St.BoxLayout({
            style_class: 'bg-switcher-card-fallback',
            orientation: Clutter.Orientation.VERTICAL,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
            x_expand: true,
            y_expand: true,
        });

        const fallbackIcon = this.app
            ? this.app.create_icon_texture(56)
            : new St.Icon({
                icon_name: 'application-x-executable-symbolic',
                icon_size: 56,
            });
        fallbackBox.add_child(fallbackIcon);
        return fallbackBox;
    }

    _syncCloseButtonVisibility() {
        const visible = this.hover || this._closeButton.hover;
        this._closeButton.ease({
            opacity: visible ? 255 : 0,
            duration: Timing.CARD_FOCUS_MS,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });
    }

    _bindSignals() {
        this._pressedButton = 0;
        this._closePressed = false;

        this._closeButton.connect('button-press-event', (_actor, event) => {
            if (event.get_button() === Clutter.BUTTON_PRIMARY) {
                this._closePressed = true;
                this._pressedButton = 0;
            }
            return Clutter.EVENT_STOP;
        });

        this._closeButton.connect('button-release-event', (_actor, event) => {
            const wasPressed = this._closePressed;
            this._closePressed = false;
            if (wasPressed && event.get_button() === Clutter.BUTTON_PRIMARY)
                this._onClose?.(this, event.get_time());
            return Clutter.EVENT_STOP;
        });

        this._closeButton.connect('leave-event', () => {
            this._closePressed = false;
            return Clutter.EVENT_PROPAGATE;
        });

        this.connect('button-press-event', (_actor, event) => {
            const button = event.get_button();
            if (button === Clutter.BUTTON_MIDDLE) {
                this._pressedButton = 0;
                this._onClose?.(this, event.get_time());
                return Clutter.EVENT_STOP;
            }
            if (button === Clutter.BUTTON_PRIMARY) {
                this._pressedButton = Clutter.BUTTON_PRIMARY;
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        });

        this.connect('button-release-event', (_actor, event) => {
            const button = event.get_button();
            if (button === Clutter.BUTTON_PRIMARY &&
                this._pressedButton === Clutter.BUTTON_PRIMARY) {
                this._pressedButton = 0;
                this._onActivate?.(this);
                return Clutter.EVENT_STOP;
            }
            this._pressedButton = 0;
            return Clutter.EVENT_PROPAGATE;
        });

        this.connect('notify::hover', () => this._syncCloseButtonVisibility());
        this._closeButton.connect('notify::hover', () => this._syncCloseButtonVisibility());

        this.connect('motion-event', () => {
            if (!this._selected)
                this._onHover?.(this);
            return Clutter.EVENT_PROPAGATE;
        });

        this._titleChangedId = this.metaWindow.connect('notify::title', () => {
            if (this._titleLabel)
                this._titleLabel.text = this.metaWindow.get_title() || '';
        });

        this._unmanagedId = this.metaWindow.connect('unmanaged', () => {
            if (this._titleChangedId && this.metaWindow) {
                this.metaWindow.disconnect(this._titleChangedId);
                this._titleChangedId = 0;
            }
            this._unmanagedId = 0;
        });

        this.connect('destroy', () => {
            if (this._unmanagedId && this.metaWindow) {
                this.metaWindow.disconnect(this._unmanagedId);
                this._unmanagedId = 0;
            }
            if (this._titleChangedId && this.metaWindow) {
                this.metaWindow.disconnect(this._titleChangedId);
                this._titleChangedId = 0;
            }
            if (this._actorDestroyId && this._windowActor) {
                this._windowActor.disconnect(this._actorDestroyId);
                this._actorDestroyId = 0;
                this._windowActor = null;
            }
        });
    }

    /**
     * Sets the grid position of this card for 2D spatial navigation.
     *
     * @param {number} row
     * @param {number} col
     * @param {number} x
     * @param {number} y
     */
    setGridCoordinates(row, col, x, y) {
        this._rowIndex = row;
        this._colIndex = col;
        this.gridX = x;
        this.gridY = y;
        this.centerX = x + this.cardWidth / 2;
        this.centerY = y + this.cardHeight / 2;
    }

    get rowIndex() {
        return this._rowIndex;
    }

    get colIndex() {
        return this._colIndex;
    }

    /**
     * Updates the visual selection state (crisp Windows 11-style focus ring).
     *
     * @param {boolean} selected
     */
    setSelected(selected) {
        if (this._selected === selected)
            return;

        this._selected = selected;
        if (selected)
            this.add_style_class_name('selected');
        else
            this.remove_style_class_name('selected');
    }
});
