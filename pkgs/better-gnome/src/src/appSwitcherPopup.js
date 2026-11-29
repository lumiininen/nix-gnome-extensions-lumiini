import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Graphene from 'gi://Graphene';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {LayoutMetrics, SettingsKey, Timing} from './constants.js';
import {WindowCard} from './windowCard.js';

/**
 * Windows 11-inspired 2D Thumbnail App Switcher styled natively for GNOME 50.
 * Supports horizontal and vertical scrolling/navigation across a multi-row grid
 * of proportional live window thumbnails.
 */
export const AppSwitcherPopup = GObject.registerClass(
class AppSwitcherPopup extends St.Widget {
    /**
     * @param {object} params
     * @param {import('gi://Gio').default.Settings} params.settings
     * @param {import('./windowManager.js').WindowManager} params.windowManager
     * @param {() => void} [params.onClosed]
     */
    _init({settings, windowManager, onClosed}) {
        super._init({
            style_class: 'bg-switcher-backdrop',
            reactive: true,
            can_focus: true,
            visible: false,
            opacity: 0,
            layout_manager: new Clutter.FixedLayout(),
        });

        this._settings = settings;
        this._windowManager = windowManager;
        this._onClosed = onClosed;

        /** @type {WindowCard[]} */
        this._cards = [];
        /** @type {WindowCard[][]} */
        this._rows = [];
        /** @type {Array<{win: import('gi://Meta').default.Window, id: number}>} */
        this._windowSignals = [];
        this._selectedIndex = 0;
        this._isOpen = false;
        this._hasModal = false;
        this._modalGrab = null;
        this._modifierMask = 0;

        // Brief hover suppression on open/scroll so pointer doesn't hijack selection
        this._hoverDisabled = false;
        this._hoverTimeoutId = 0;

        // 2D Viewport scroll state
        this._scrollX = 0;
        this._scrollY = 0;
        this._maxScrollX = 0;
        this._maxScrollY = 0;
        this._viewportWidth = 0;
        this._viewportHeight = 0;
        this._canvasWidth = 0;
        this._canvasHeight = 0;

        // Continuous 2D touchpad scrub accumulators
        this._scrubAccumX = 0;
        this._scrubAccumY = 0;

        this._buildContainerUI();
        this._bindEvents();

        Main.layoutManager.uiGroup.add_child(this);
    }

    get isOpen() {
        return this._isOpen;
    }

    _buildContainerUI() {
        this._container = new St.BoxLayout({
            style_class: 'bg-switcher-container',
            orientation: Clutter.Orientation.VERTICAL,
            reactive: true,
            pivot_point: new Graphene.Point({x: 0.5, y: 0.5}),
        });
        // Prevent clicks inside the container from closing the backdrop
        this._container.connect('button-press-event', () => Clutter.EVENT_STOP);
        this.add_child(this._container);

        // Clipped 2D Viewport holding the fixed-layout card canvas + overlay scrollbars
        this._viewportOverlay = new St.Widget({
            style_class: 'bg-switcher-viewport-overlay',
            layout_manager: new Clutter.FixedLayout(),
        });
        this._container.add_child(this._viewportOverlay);

        this._viewport = new St.Widget({
            style_class: 'bg-switcher-viewport',
            clip_to_allocation: true,
            layout_manager: new Clutter.FixedLayout(),
        });
        this._viewport.set_position(0, 0);
        this._viewportOverlay.add_child(this._viewport);

        this._canvas = new St.Widget({
            style_class: 'bg-switcher-canvas',
            layout_manager: new Clutter.FixedLayout(),
        });
        this._viewport.add_child(this._canvas);

        // Horizontal & Vertical GNOME-styled scrollbar indicators
        this._hScrollbarTrack = new St.Widget({
            style_class: 'bg-switcher-scrollbar-track-h',
            visible: false,
            layout_manager: new Clutter.FixedLayout(),
        });
        this._hScrollbarThumb = new St.Widget({
            style_class: 'bg-switcher-scrollbar-thumb',
        });
        this._hScrollbarTrack.add_child(this._hScrollbarThumb);
        this._viewportOverlay.add_child(this._hScrollbarTrack);

        this._vScrollbarTrack = new St.Widget({
            style_class: 'bg-switcher-scrollbar-track-v',
            visible: false,
            layout_manager: new Clutter.FixedLayout(),
        });
        this._vScrollbarThumb = new St.Widget({
            style_class: 'bg-switcher-scrollbar-thumb',
        });
        this._vScrollbarTrack.add_child(this._vScrollbarThumb);
        this._viewportOverlay.add_child(this._vScrollbarTrack);

        // Subtle footer with selected window app/workspace metadata & navigation hint
        this._footerBox = new St.BoxLayout({
            style_class: 'bg-switcher-footer',
            orientation: Clutter.Orientation.HORIZONTAL,
            x_expand: true,
        });
        this._footerAppLabel = new St.Label({
            style_class: 'bg-switcher-footer-label',
            text: '',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._footerAppLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;

        this._footerHintLabel = new St.Label({
            style_class: 'bg-switcher-footer-hint',
            text: '',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._footerBox.add_child(this._footerAppLabel);
        this._footerBox.add_child(this._footerHintLabel);
        this._container.add_child(this._footerBox);
    }

    _bindEvents() {
        Main.layoutManager.connectObject(
            'system-modal-opened',
            () => this.close(false),
            this
        );

        // Clicking outside the switcher container dismisses the switcher
        this.connect('button-press-event', () => {
            this.close(false);
            return Clutter.EVENT_STOP;
        });

        // 2D Scroll handling (2-finger touchpad smooth scroll & mouse wheel)
        this.connect('scroll-event', (_actor, event) => {
            if (!this._isOpen)
                return Clutter.EVENT_PROPAGATE;

            const direction = event.get_scroll_direction();
            const modifiers = event.get_state();
            const shiftPressed = (modifiers & Clutter.ModifierType.SHIFT_MASK) !== 0;

            if (direction === Clutter.ScrollDirection.SMOOTH) {
                const [dx, dy] = event.get_scroll_delta();
                if (dx === 0 && dy === 0)
                    return Clutter.EVENT_STOP;
                this._disableHover();
                const pixelStep = 48;
                this.handleTouchpadScrub(dx * pixelStep, dy * pixelStep, true);
                return Clutter.EVENT_STOP;
            }

            this._disableHover();

            if (direction === Clutter.ScrollDirection.LEFT ||
                (direction === Clutter.ScrollDirection.UP && shiftPressed)) {
                this.moveHorizontal(-1);
                return Clutter.EVENT_STOP;
            }
            if (direction === Clutter.ScrollDirection.RIGHT ||
                (direction === Clutter.ScrollDirection.DOWN && shiftPressed)) {
                this.moveHorizontal(1);
                return Clutter.EVENT_STOP;
            }
            if (direction === Clutter.ScrollDirection.UP) {
                if (this._rows.length > 1)
                    this.moveVertical(-1);
                else
                    this.moveHorizontal(-1);
                return Clutter.EVENT_STOP;
            }
            if (direction === Clutter.ScrollDirection.DOWN) {
                if (this._rows.length > 1)
                    this.moveVertical(1);
                else
                    this.moveHorizontal(1);
                return Clutter.EVENT_STOP;
            }

            return Clutter.EVENT_STOP;
        });

        // Keyboard navigation (2D Arrow keys, Tab/Shift+Tab, Enter/Space, Escape, Delete)
        this.connect('key-press-event', (_actor, event) => {
            if (!this._isOpen)
                return Clutter.EVENT_PROPAGATE;

            const symbol = event.get_key_symbol();
            const modifiers = event.get_state();
            const shift = (modifiers & Clutter.ModifierType.SHIFT_MASK) !== 0;

            switch (symbol) {
            case Clutter.KEY_Escape:
                this.close(false);
                return Clutter.EVENT_STOP;

            case Clutter.KEY_Return:
            case Clutter.KEY_KP_Enter:
            case Clutter.KEY_space:
                this.close(true);
                return Clutter.EVENT_STOP;

            case Clutter.KEY_Left:
            case Clutter.KEY_h:
                this._disableHover();
                this.moveHorizontal(-1);
                return Clutter.EVENT_STOP;

            case Clutter.KEY_Right:
            case Clutter.KEY_l:
                this._disableHover();
                this.moveHorizontal(1);
                return Clutter.EVENT_STOP;

            case Clutter.KEY_Up:
            case Clutter.KEY_k:
                this._disableHover();
                this.moveVertical(-1);
                return Clutter.EVENT_STOP;

            case Clutter.KEY_Down:
            case Clutter.KEY_j:
                this._disableHover();
                this.moveVertical(1);
                return Clutter.EVENT_STOP;

            case Clutter.KEY_Tab:
            case Clutter.KEY_ISO_Left_Tab:
                this._disableHover();
                this.moveHorizontal(shift ? -1 : 1, true);
                return Clutter.EVENT_STOP;

            case Clutter.KEY_Delete:
            case Clutter.KEY_BackSpace: {
                const selectedCard = this._cards[this._selectedIndex];
                if (selectedCard)
                    this._closeCardWindow(selectedCard);
                return Clutter.EVENT_STOP;
            }

            default:
                return Clutter.EVENT_STOP;
            }
        });

        // Activate selected window on modifier release when opened via Alt+Tab
        this.connect('key-release-event', () => {
            if (!this._isOpen || !this._modifierMask)
                return Clutter.EVENT_PROPAGATE;

            const [, , mods] = global.get_pointer();
            if ((mods & this._modifierMask) === 0) {
                this.close(true);
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        });
    }

    /**
     * Opens and populates the 2D App Switcher on the primary/current monitor.
     *
     * @param {object} [options]
     * @param {boolean} [options.grabModal=true]
     * @param {number} [options.initialSelectionOffset=1]
     * @param {number} [options.modifierMask=0]
     * @returns {boolean} True if opened with at least one window
     */
    open({grabModal = true, initialSelectionOffset = 1, modifierMask = 0} = {}) {
        const windows = this._windowManager.getSwitchableWindows();
        if (windows.length === 0)
            return false;

        this._scrubAccumX = 0;
        this._scrubAccumY = 0;
        this._modifierMask = modifierMask;

        const monitor = Main.layoutManager.currentMonitor || Main.layoutManager.primaryMonitor;
        this.set_position(monitor.x, monitor.y);
        this.set_size(monitor.width, monitor.height);

        this._populateGrid(windows, monitor);

        const initialIdx = windows.length > 1
            ? (initialSelectionOffset % windows.length + windows.length) % windows.length
            : 0;
        this._selectIndex(initialIdx, false);

        this._isOpen = true;
        this.visible = true;
        this._disableHover();

        if (grabModal) {
            this.ensureModal();
            // Handle fast Alt+Tab where Alt was released before the modal grab took effect
            if (this._modifierMask) {
                const [, , mods] = global.get_pointer();
                if ((mods & this._modifierMask) === 0) {
                    this.close(true);
                    return true;
                }
            }
        }

        this.remove_all_transitions();
        this._container.remove_all_transitions();
        this._container.scale_x = 0.96;
        this._container.scale_y = 0.96;
        this._container.ease({
            scale_x: 1.0,
            scale_y: 1.0,
            duration: Timing.POPUP_FADE_IN_MS,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
        });

        this.ease({
            opacity: 255,
            duration: Timing.POPUP_FADE_IN_MS,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });

        return true;
    }

    /**
     * Acquires GNOME Shell modal focus if not already held.
     */
    ensureModal() {
        if (this._hasModal || !this._isOpen)
            return;
        const grab = Main.pushModal(this, {
            actionMode: Shell.ActionMode.NONE,
        });
        if (grab) {
            this._modalGrab = grab;
            this._hasModal = true;
        }
        this.grab_key_focus();
    }

    _disableHover() {
        this._hoverDisabled = true;
        if (this._hoverTimeoutId) {
            GLib.source_remove(this._hoverTimeoutId);
            this._hoverTimeoutId = 0;
        }
        this._hoverTimeoutId = GLib.timeout_add_once(
            GLib.PRIORITY_DEFAULT,
            Timing.HOVER_SUPPRESS_MS,
            () => {
                this._hoverTimeoutId = 0;
                this._hoverDisabled = false;
            }
        );
    }

    _clearHoverTimeout() {
        if (this._hoverTimeoutId) {
            GLib.source_remove(this._hoverTimeoutId);
            this._hoverTimeoutId = 0;
        }
        this._hoverDisabled = false;
    }

    _disconnectWindowSignals() {
        for (const {win, id} of this._windowSignals) {
            if (win && id)
                win.disconnect(id);
        }
        this._windowSignals = [];
    }

    /**
     * Builds the multi-row 2D grid of WindowCards and computes the scrollable viewport bounds.
     *
     * @param {import('gi://Meta').default.Window[]} windows
     * @param {import('resource:///org/gnome/shell/ui/layout.js').Monitor} monitor
     */
    _populateGrid(windows, monitor) {
        this._disconnectWindowSignals();
        this._canvas.destroy_all_children();
        this._cards = [];
        this._rows = [];

        const thumbnailHeight = this._settings.get_int(SettingsKey.THUMBNAIL_ROW_HEIGHT);
        const maxCols = this._settings.get_int(SettingsKey.MAX_COLUMNS_PER_ROW);
        const gap = LayoutMetrics.CARD_GAP;
        const pad = LayoutMetrics.CONTAINER_PADDING;

        // Instantiate cards with aspect-ratio-aware widths
        for (const metaWindow of windows) {
            const app = this._windowManager.getWindowApp(metaWindow);
            const card = new WindowCard({
                metaWindow,
                app,
                thumbnailHeight,
                onActivate: clickedCard => {
                    const idx = this._cards.indexOf(clickedCard);
                    if (idx !== -1)
                        this._selectIndex(idx, false);
                    this.close(true);
                },
                onHover: hoveredCard => {
                    if (this._hoverDisabled)
                        return;
                    const idx = this._cards.indexOf(hoveredCard);
                    if (idx !== -1)
                        this._selectIndex(idx, false);
                },
                onClose: closedCard => {
                    this._closeCardWindow(closedCard);
                },
            });
            this._cards.push(card);

            const unmanagedId = metaWindow.connect('unmanaged', () => {
                if (!this._isOpen)
                    return;
                const liveCard = this._cards.find(c => c.metaWindow === metaWindow);
                if (liveCard)
                    this._removeCardFromGrid(liveCard);
            });
            this._windowSignals.push({win: metaWindow, id: unmanagedId});
        }

        // Partition cards into rows of up to maxCols cards
        for (let i = 0; i < this._cards.length; i += maxCols)
            this._rows.push(this._cards.slice(i, i + maxCols));

        // Measure row widths and total canvas dimensions
        const rowWidths = this._rows.map(row =>
            row.reduce((sum, c) => sum + c.cardWidth, 0) +
            Math.max(0, row.length - 1) * gap
        );
        const maxRowWidth = Math.max(...rowWidths, 0);
        const rowHeight = thumbnailHeight + LayoutMetrics.CARD_HEADER_HEIGHT;

        this._canvasWidth = maxRowWidth + pad * 2;
        this._canvasHeight =
            this._rows.length * rowHeight +
            Math.max(0, this._rows.length - 1) * gap +
            pad * 2;

        // Place each card at exact 2D coordinates inside the fixed canvas
        for (let r = 0; r < this._rows.length; r++) {
            const row = this._rows[r];
            const rWidth = rowWidths[r];
            // Center shorter rows relative to the widest row
            let cursorX = pad + Math.round((maxRowWidth - rWidth) / 2);
            const cursorY = pad + r * (rowHeight + gap);

            for (let c = 0; c < row.length; c++) {
                const card = row[c];
                card.set_position(cursorX, cursorY);
                card.setGridCoordinates(r, c, cursorX, cursorY);
                this._canvas.add_child(card);
                cursorX += card.cardWidth + gap;
            }
        }

        this._canvas.set_size(this._canvasWidth, this._canvasHeight);

        // Constrain viewport to monitor bounds so large grids scroll horizontally & vertically
        const maxViewportW = Math.round(monitor.width * LayoutMetrics.MAX_VIEWPORT_WIDTH_RATIO);
        const maxViewportH = Math.round(monitor.height * LayoutMetrics.MAX_VIEWPORT_HEIGHT_RATIO);

        this._viewportWidth = Math.min(this._canvasWidth, maxViewportW);
        this._viewportHeight = Math.min(this._canvasHeight, maxViewportH);

        this._viewport.set_size(this._viewportWidth, this._viewportHeight);
        this._viewportOverlay.set_size(this._viewportWidth, this._viewportHeight);

        this._maxScrollX = Math.max(0, this._canvasWidth - this._viewportWidth);
        this._maxScrollY = Math.max(0, this._canvasHeight - this._viewportHeight);

        this._scrollX = 0;
        this._scrollY = 0;
        this._canvas.set_position(0, 0);

        // Center the switcher container on the monitor
        const footerHeight = 32;
        const containerW = this._viewportWidth;
        const containerH = this._viewportHeight + footerHeight;
        this._container.set_size(containerW, containerH);
        this._container.set_position(
            Math.round((monitor.width - containerW) / 2),
            Math.round((monitor.height - containerH) / 2)
        );

        this._updateScrollbars();
    }

    resetScrubAccumulators() {
        this._scrubAccumX = 0;
        this._scrubAccumY = 0;
    }

    /**
     * Handles continuous 2D touchpad scrubbing / smooth scrolling deltas (dx, dy).
     * Both pans the 2D viewport and steps card selection horizontally and vertically,
     * with axis-dominant damping so slight finger wobble doesn't jump rows unexpectedly.
     *
     * @param {number} dx Horizontal delta
     * @param {number} dy Vertical delta
     * @param {boolean} [directScroll=false] Whether triggered by 2-finger smooth scroll
     */
    handleTouchpadScrub(dx, dy, directScroll = false) {
        if (!this._isOpen || this._cards.length === 0)
            return;

        const sensitivity = this._settings.get_double(SettingsKey.SWIPE_SENSITIVITY);
        let scaledDx = dx * sensitivity;
        let scaledDy = dy * sensitivity;

        if (!directScroll) {
            const absX = Math.abs(scaledDx);
            const absY = Math.abs(scaledDy);
            if (absX > absY * 1.8)
                scaledDy *= 0.25;
            else if (absY > absX * 1.8)
                scaledDx *= 0.25;
        }

        if (directScroll && (this._maxScrollX > 0 || this._maxScrollY > 0))
            this.panViewport(scaledDx, scaledDy, false);

        this._scrubAccumX += scaledDx;
        this._scrubAccumY += scaledDy;

        const stepX = LayoutMetrics.SCRUB_STEP_X_PX;
        const stepY = LayoutMetrics.SCRUB_STEP_Y_PX;

        while (Math.abs(this._scrubAccumX) >= stepX) {
            const dirX = this._scrubAccumX > 0 ? 1 : -1;
            this._scrubAccumX -= dirX * stepX;
            this.moveHorizontal(dirX, false);
        }

        while (Math.abs(this._scrubAccumY) >= stepY) {
            const dirY = this._scrubAccumY > 0 ? 1 : -1;
            this._scrubAccumY -= dirY * stepY;
            if (this._rows.length > 1)
                this.moveVertical(dirY, false);
            else
                this.moveHorizontal(dirY, false);
        }
    }

    /**
     * Moves selection horizontally across columns (optionally wrapping across rows).
     *
     * @param {number} deltaCols -1 for left, +1 for right
     * @param {boolean} [wrapAll=true] Whether to wrap across rows/ends
     */
    moveHorizontal(deltaCols, wrapAll = true) {
        if (this._cards.length === 0)
            return;

        const currentCard = this._cards[this._selectedIndex];
        if (!currentCard)
            return;

        if (wrapAll) {
            const nextIdx =
                (this._selectedIndex + deltaCols + this._cards.length) %
                this._cards.length;
            this._selectIndex(nextIdx, true);
            return;
        }

        const nextIdx = Math.max(
            0,
            Math.min(this._cards.length - 1, this._selectedIndex + deltaCols)
        );
        this._selectIndex(nextIdx, true);
    }

    /**
     * Moves selection vertically across rows in the 2D grid, picking the card
     * in the target row that is horizontally closest to the current card's center.
     *
     * @param {number} deltaRows -1 for up, +1 for down
     * @param {boolean} [wrap=true]
     */
    moveVertical(deltaRows, wrap = true) {
        if (this._rows.length <= 1)
            return;

        const currentCard = this._cards[this._selectedIndex];
        if (!currentCard)
            return;

        let targetRowIdx = currentCard.rowIndex + deltaRows;
        if (wrap) {
            targetRowIdx =
                (targetRowIdx % this._rows.length + this._rows.length) %
                this._rows.length;
        } else {
            targetRowIdx = Math.max(
                0,
                Math.min(this._rows.length - 1, targetRowIdx)
            );
        }

        const targetRow = this._rows[targetRowIdx];
        if (!targetRow || targetRow.length === 0)
            return;

        let bestCard = targetRow[0];
        let bestDist = Math.abs(bestCard.centerX - currentCard.centerX);

        for (let i = 1; i < targetRow.length; i++) {
            const candidate = targetRow[i];
            const dist = Math.abs(candidate.centerX - currentCard.centerX);
            if (dist < bestDist) {
                bestDist = dist;
                bestCard = candidate;
            }
        }

        const nextIdx = this._cards.indexOf(bestCard);
        if (nextIdx !== -1)
            this._selectIndex(nextIdx, true);
    }

    /**
     * Directly pans the 2D scroll viewport by (dx, dy) in pixels.
     *
     * @param {number} dx
     * @param {number} dy
     * @param {boolean} [animate=true]
     */
    panViewport(dx, dy, animate = true) {
        const nextX = Math.max(0, Math.min(this._maxScrollX, this._scrollX + dx));
        const nextY = Math.max(0, Math.min(this._maxScrollY, this._scrollY + dy));
        this._setViewportScroll(nextX, nextY, animate);
    }

    /**
     * Updates the selected card index, refreshes footer metadata, and scrolls
     * the 2D viewport so the newly focused card is completely visible.
     *
     * @param {number} index
     * @param {boolean} [animateScroll=true]
     */
    _selectIndex(index, animateScroll = true) {
        if (this._cards.length === 0)
            return;

        const clamped = Math.max(0, Math.min(this._cards.length - 1, index));
        this._selectedIndex = clamped;

        for (let i = 0; i < this._cards.length; i++)
            this._cards[i].setSelected(i === clamped);

        const activeCard = this._cards[clamped];
        if (activeCard) {
            this._ensureCardVisible(activeCard, animateScroll);
            this._updateFooter(activeCard);
        }
    }

    /**
     * Scrolls the 2D viewport horizontally and vertically to keep `card` in view.
     *
     * @param {WindowCard} card
     * @param {boolean} animate
     */
    _ensureCardVisible(card, animate) {
        const pad = LayoutMetrics.CONTAINER_PADDING;
        const cardLeft = card.gridX - pad;
        const cardRight = card.gridX + card.cardWidth + pad;
        const cardTop = card.gridY - pad;
        const cardBottom = card.gridY + card.cardHeight + pad;

        let targetScrollX = this._scrollX;
        let targetScrollY = this._scrollY;

        if (cardLeft < targetScrollX)
            targetScrollX = cardLeft;
        else if (cardRight > targetScrollX + this._viewportWidth)
            targetScrollX = cardRight - this._viewportWidth;

        if (cardTop < targetScrollY)
            targetScrollY = cardTop;
        else if (cardBottom > targetScrollY + this._viewportHeight)
            targetScrollY = cardBottom - this._viewportHeight;

        targetScrollX = Math.max(0, Math.min(this._maxScrollX, targetScrollX));
        targetScrollY = Math.max(0, Math.min(this._maxScrollY, targetScrollY));

        this._setViewportScroll(targetScrollX, targetScrollY, animate);
    }

    /**
     * Applies 2D scroll offsets to the card canvas and updates both scrollbar thumbs.
     *
     * @param {number} scrollX
     * @param {number} scrollY
     * @param {boolean} animate
     */
    _setViewportScroll(scrollX, scrollY, animate) {
        this._scrollX = scrollX;
        this._scrollY = scrollY;

        this._canvas.remove_all_transitions();
        if (animate) {
            this._canvas.ease({
                x: -Math.round(scrollX),
                y: -Math.round(scrollY),
                duration: Timing.VIEWPORT_SCROLL_MS,
                mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            });
        } else {
            this._canvas.set_position(-Math.round(scrollX), -Math.round(scrollY));
        }

        this._updateScrollbars();
    }

    _updateScrollbars() {
        if (this._maxScrollX > 0 && this._canvasWidth > 0) {
            this._hScrollbarTrack.visible = true;
            const trackW = Math.max(40, this._viewportWidth - 32);
            this._hScrollbarTrack.set_position(16, this._viewportHeight - 10);
            this._hScrollbarTrack.set_size(trackW, 5);

            const thumbW = Math.min(
                trackW,
                Math.max(36, Math.round((this._viewportWidth / this._canvasWidth) * trackW))
            );
            const thumbX = Math.round(
                (this._scrollX / this._maxScrollX) * (trackW - thumbW)
            );
            this._hScrollbarThumb.set_position(thumbX, 0);
            this._hScrollbarThumb.set_size(thumbW, 5);
        } else {
            this._hScrollbarTrack.visible = false;
        }

        if (this._maxScrollY > 0 && this._canvasHeight > 0) {
            this._vScrollbarTrack.visible = true;
            const trackH = Math.max(40, this._viewportHeight - 32);
            this._vScrollbarTrack.set_position(this._viewportWidth - 10, 16);
            this._vScrollbarTrack.set_size(5, trackH);

            const thumbH = Math.min(
                trackH,
                Math.max(36, Math.round((this._viewportHeight / this._canvasHeight) * trackH))
            );
            const thumbY = Math.round(
                (this._scrollY / this._maxScrollY) * (trackH - thumbH)
            );
            this._vScrollbarThumb.set_position(0, thumbY);
            this._vScrollbarThumb.set_size(5, thumbH);
        } else {
            this._vScrollbarTrack.visible = false;
        }
    }

    /**
     * Updates the bottom GNOME status bar with app name, workspace badge, and grid position.
     *
     * @param {WindowCard} card
     */
    _updateFooter(card) {
        const appName = card.app ? card.app.get_name() : 'Application';
        const title = card.metaWindow.get_title();
        const ws = card.metaWindow.get_workspace();
        const wsText = ws ? `Workspace ${ws.index() + 1}` : 'All Workspaces';
        this._footerAppLabel.text = title && title !== appName
            ? `${appName}  —  ${title}`
            : appName;
        this._footerHintLabel.text =
            `${wsText}  •  ${this._selectedIndex + 1} / ${this._cards.length}`;
    }

    _removeCardFromGrid(card) {
        const remaining = this._cards
            .filter(c => c !== card)
            .map(c => c.metaWindow);

        if (remaining.length === 0) {
            this.close(false);
            return;
        }

        const monitor = Main.layoutManager.currentMonitor || Main.layoutManager.primaryMonitor;
        const prevIdx = Math.min(this._selectedIndex, remaining.length - 1);
        this._populateGrid(remaining, monitor);
        this._selectIndex(prevIdx, false);
    }

    /**
     * Closes a window from its card and rebuilds the grid or closes the popup if empty.
     *
     * @param {WindowCard} card
     */
    _closeCardWindow(card) {
        this._windowManager.closeWindow(card.metaWindow);
        this._removeCardFromGrid(card);
    }

    /**
     * Closes the switcher popup and optionally activates the selected window.
     *
     * @param {boolean} [activateSelected=false]
     */
    close(activateSelected = false) {
        if (!this._isOpen)
            return;

        this._isOpen = false;
        this._modifierMask = 0;
        this._clearHoverTimeout();

        const selectedCard = this._cards[this._selectedIndex];
        const targetWindow = activateSelected && selectedCard
            ? selectedCard.metaWindow
            : null;

        this._disconnectWindowSignals();
        this._releaseModal();

        if (targetWindow)
            this._windowManager.activateWindow(targetWindow);

        this.remove_all_transitions();
        this.ease({
            opacity: 0,
            duration: Timing.POPUP_FADE_OUT_MS,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete: () => {
                if (!this._isOpen) {
                    this.visible = false;
                    this._canvas.destroy_all_children();
                    this._cards = [];
                    this._rows = [];
                }
            },
        });

        this._onClosed?.();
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
            // Modal stack may have already been popped by GNOME Shell
        }
        this._modalGrab = null;
        this._hasModal = false;
    }

    destroy() {
        this._isOpen = false;
        this._modifierMask = 0;
        this._clearHoverTimeout();
        this._disconnectWindowSignals();
        Main.layoutManager.disconnectObject(this);
        this._releaseModal();
        this._canvas?.destroy_all_children();
        this._cards = [];
        this._rows = [];
        super.destroy();
    }
});
