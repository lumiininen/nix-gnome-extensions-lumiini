import Clutter from 'gi://Clutter';
import GdkPixbuf from 'gi://GdkPixbuf';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Graphene from 'gi://Graphene';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {CaretLocator} from './caretLocator.js';
import {EntryType, Layout, SettingsKey, TabId, Timing} from './constants.js';
import {EMOJI_CATEGORIES, EMOJI_ITEMS} from './emojiData.js';
import {SYMBOL_CATEGORIES, SYMBOL_ITEMS} from './symbolData.js';

function attachClickHandler(actor, onClick, {stopPropagation = true} = {}) {
    let pressed = false;
    const stop = stopPropagation ? Clutter.EVENT_STOP : Clutter.EVENT_PROPAGATE;

    actor.connect('button-press-event', (_a, event) => {
        if (event.get_button() === Clutter.BUTTON_PRIMARY)
            pressed = true;
        return stop;
    });
    actor.connect('button-release-event', (_a, event) => {
        const wasPressed = pressed;
        pressed = false;
        if (wasPressed && event.get_button() === Clutter.BUTTON_PRIMARY)
            onClick?.(event);
        return stop;
    });
    actor.connect('leave-event', () => {
        pressed = false;
        return Clutter.EVENT_PROPAGATE;
    });
}

function makeActionButton({styleClass, iconName = null, iconSize = 14, label = null, onClick}) {
    let child;
    if (iconName && label) {
        const box = new St.BoxLayout({
            orientation: Clutter.Orientation.HORIZONTAL,
            style_class: 'gwclipb-btn-inner',
            y_align: Clutter.ActorAlign.CENTER,
        });
        box.add_child(new St.Icon({icon_name: iconName, icon_size: iconSize}));
        box.add_child(new St.Label({text: label, y_align: Clutter.ActorAlign.CENTER}));
        child = box;
    } else if (label) {
        child = new St.Label({text: label, y_align: Clutter.ActorAlign.CENTER});
    } else {
        child = new St.Icon({icon_name: iconName, icon_size: iconSize});
    }

    const btn = new St.Bin({
        style_class: styleClass,
        child,
        reactive: true,
        track_hover: true,
        can_focus: false,
        y_align: Clutter.ActorAlign.CENTER,
    });
    attachClickHandler(btn, onClick);
    return btn;
}

function formatRelativeTime(timestamp) {
    if (!timestamp)
        return '';
    const diffSec = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
    if (diffSec < 45)
        return 'Just now';
    const diffMin = Math.floor(diffSec / 60);
    if (diffMin < 60)
        return `${diffMin}m ago`;
    const diffHr = Math.floor(diffMin / 60);
    if (diffHr < 24)
        return `${diffHr}h ago`;
    const diffDay = Math.floor(diffHr / 24);
    if (diffDay === 1)
        return 'Yesterday';
    return `${diffDay}d ago`;
}

function formatByteSize(bytes) {
    if (!bytes || bytes <= 0)
        return '';
    if (bytes < 1024)
        return `${bytes} B`;
    if (bytes < 1024 * 1024)
        return `${Math.round(bytes / 1024)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatTextPreview(text) {
    const trimmed = text.replace(/\r\n/g, '\n').trim();
    if (!trimmed)
        return '(whitespace)';
    const lines = trimmed.split('\n').slice(0, 3).map(l => l.trimEnd());
    let joined = lines.join('\n');
    if (joined.length > 220)
        joined = `${joined.slice(0, 219)}…`;
    return joined;
}

function formatCodepoints(str) {
    const cps = [];
    for (const ch of str) {
        const cp = ch.codePointAt(0);
        if (cp !== undefined)
            cps.push(`U+${cp.toString(16).toUpperCase().padStart(4, '0')}`);
        if (cps.length >= 2)
            break;
    }
    return cps.join(' ');
}

/**
 * Windows 11-inspired Clipboard, Emoji & Special Characters popup
 * styled in GTK4 / Adwaita Dark for GNOME Shell 50.
 */
export const ClipboardPopup = GObject.registerClass(
class ClipboardPopup extends St.Widget {
    _init({settings, clipboardManager, pasteHelper}) {
        super._init({
            style_class: 'gwclipb-backdrop',
            reactive: true,
            can_focus: true,
            visible: false,
            opacity: 0,
            layout_manager: new Clutter.FixedLayout(),
        });

        this._settings = settings;
        this._clipboardManager = clipboardManager;
        this._pasteHelper = pasteHelper;
        this._caretLocator = new CaretLocator();

        this._isOpen = false;
        this._hasModal = false;
        this._modalGrab = null;
        this._unredirectDisabled = false;
        this._searchDebounceId = 0;
        this._gridBatchIdleId = 0;

        this._activeTab = TabId.CLIPBOARD;
        this._emojiCategory = 'all';
        this._symbolCategory = 'all';
        this._selectedIndex = 0;
        this._prevSelectedIndex = -1;

        /** @type {Array<{actor: Clutter.Actor, onActivate: (opts?: object) => void, entry?: object, caption?: string}>} */
        this._visibleItems = [];

        this._buildUI();
        this._bindEvents();
        this._syncCaptureButton();

        this._unsubClipboard = this._clipboardManager.onChanged(() => {
            this._syncCaptureButton();
            if (this._isOpen && this._activeTab === TabId.CLIPBOARD)
                this._renderActiveTab(false);
        });

        Main.layoutManager.uiGroup.add_child(this);
    }

    _buildUI() {
        this._blurEffect = new Shell.BlurEffect({
            name: 'gwclipb-blur',
            mode: Shell.BlurMode.BACKGROUND,
            radius: 14,
            brightness: 0.9,
        });

        this._panel = new St.BoxLayout({
            style_class: 'gwclipb-panel',
            orientation: Clutter.Orientation.VERTICAL,
            reactive: true,
            pivot_point: new Graphene.Point({x: 0.5, y: 0.5}),
            effect: this._blurEffect,
        });
        this._panel.set_size(Layout.POPUP_WIDTH, Layout.POPUP_HEIGHT);
        this._panel.connect('button-press-event', () => Clutter.EVENT_STOP);
        this._panel.connect('button-release-event', () => Clutter.EVENT_STOP);
        this.add_child(this._panel);

        // --- Header: GTK4 ViewSwitcher Tabs + Capture Toggle + Clear ---
        this._headerBar = new St.BoxLayout({
            style_class: 'gwclipb-header',
            orientation: Clutter.Orientation.HORIZONTAL,
            x_expand: true,
        });

        this._tabStrip = new St.BoxLayout({
            style_class: 'gwclipb-tab-strip',
            orientation: Clutter.Orientation.HORIZONTAL,
            x_expand: true,
        });

        this._tabButtons = {};
        const tabs = [
            {id: TabId.CLIPBOARD, icon: 'edit-paste-symbolic', label: 'Clipboard'},
            {id: TabId.EMOJI, icon: 'face-smile-symbolic', label: 'Emoji'},
            {id: TabId.SYMBOLS, icon: 'accessories-character-map-symbolic', label: 'Symbols'},
        ];
        for (const tab of tabs) {
            const box = new St.BoxLayout({
                orientation: Clutter.Orientation.HORIZONTAL,
                style_class: 'gwclipb-tab-inner',
                y_align: Clutter.ActorAlign.CENTER,
            });
            box.add_child(new St.Icon({icon_name: tab.icon, icon_size: 14}));
            box.add_child(new St.Label({text: tab.label, y_align: Clutter.ActorAlign.CENTER}));

            const btn = new St.Bin({
                style_class: 'gwclipb-tab',
                child: box,
                reactive: true,
                track_hover: true,
                x_expand: true,
            });
            attachClickHandler(btn, () => this._switchTab(tab.id));

            this._tabButtons[tab.id] = btn;
            this._tabStrip.add_child(btn);
        }
        this._headerBar.add_child(this._tabStrip);

        this._captureIcon = new St.Icon({icon_name: 'media-record-symbolic', icon_size: 12});
        this._captureLabel = new St.Label({text: 'REC', y_align: Clutter.ActorAlign.CENTER});
        const captureInner = new St.BoxLayout({
            orientation: Clutter.Orientation.HORIZONTAL,
            style_class: 'gwclipb-btn-inner',
            y_align: Clutter.ActorAlign.CENTER,
        });
        captureInner.add_child(this._captureIcon);
        captureInner.add_child(this._captureLabel);

        this._captureButton = new St.Bin({
            style_class: 'gwclipb-capture-btn',
            child: captureInner,
            reactive: true,
            track_hover: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        attachClickHandler(this._captureButton, () => {
            const next = !this._clipboardManager.isCaptureEnabled();
            this._clipboardManager.setCaptureEnabled(next);
            this._syncCaptureButton();
            this._statusLabel.text = next
                ? 'Clipboard capturing resumed'
                : 'Clipboard capturing paused';
        });
        this._headerBar.add_child(this._captureButton);

        this._clearButton = makeActionButton({
            styleClass: 'gwclipb-clear-btn',
            label: 'Clear',
            onClick: () => this._clipboardManager.clearUnpinned(),
        });
        this._headerBar.add_child(this._clearButton);
        this._panel.add_child(this._headerBar);

        // --- Search Bar ---
        this._searchEntry = new St.Entry({
            style_class: 'gwclipb-search',
            hint_text: 'Search clipboard…',
            can_focus: true,
            x_expand: true,
        });
        this._searchEntry.set_primary_icon(
            new St.Icon({icon_name: 'edit-find-symbolic', icon_size: 14})
        );
        this._panel.add_child(this._searchEntry);

        // --- Paused Banner (shown when capturing is turned off) ---
        this._pausedBanner = new St.Bin({
            style_class: 'gwclipb-paused-banner',
            reactive: true,
            track_hover: true,
            visible: false,
            x_expand: true,
            child: new St.Label({
                text: 'Capturing paused — new copies are not saved (click to resume)',
                x_align: Clutter.ActorAlign.CENTER,
            }),
        });
        attachClickHandler(this._pausedBanner, () => {
            this._clipboardManager.setCaptureEnabled(true);
            this._syncCaptureButton();
        });
        this._panel.add_child(this._pausedBanner);

        // --- Category Chips Row (Emoji / Symbols tabs) ---
        this._categoryScroll = new St.ScrollView({
            style_class: 'gwclipb-category-scroll',
            hscrollbar_policy: St.PolicyType.AUTOMATIC,
            vscrollbar_policy: St.PolicyType.NEVER,
            visible: false,
            x_expand: true,
        });
        this._categoryRow = new St.BoxLayout({
            style_class: 'gwclipb-category-row',
            orientation: Clutter.Orientation.HORIZONTAL,
        });
        this._categoryScroll.set_child(this._categoryRow);
        this._panel.add_child(this._categoryScroll);

        // --- Scrollable Content Area ---
        this._scrollView = new St.ScrollView({
            style_class: 'gwclipb-scroll',
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
            overlay_scrollbars: true,
            x_expand: true,
            y_expand: true,
        });
        this._contentBox = new St.BoxLayout({
            style_class: 'gwclipb-content',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
        });
        this._scrollView.set_child(this._contentBox);
        this._panel.add_child(this._scrollView);

        // --- Bottom Info / Character Preview Strip ---
        this._statusLabel = new St.Label({
            style_class: 'gwclipb-status',
            text: '',
            x_expand: true,
        });
        this._statusLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        this._panel.add_child(this._statusLabel);
    }

    _syncCaptureButton() {
        const enabled = this._clipboardManager.isCaptureEnabled();
        if (enabled) {
            this._captureButton.add_style_class_name('active');
            this._captureButton.remove_style_class_name('paused');
            this._captureIcon.icon_name = 'media-record-symbolic';
            this._captureLabel.text = 'REC';
        } else {
            this._captureButton.remove_style_class_name('active');
            this._captureButton.add_style_class_name('paused');
            this._captureIcon.icon_name = 'media-playback-pause-symbolic';
            this._captureLabel.text = 'Paused';
        }
        if (this._pausedBanner)
            this._pausedBanner.visible = !enabled && this._activeTab === TabId.CLIPBOARD;
    }

    _bindEvents() {
        Main.layoutManager.connectObject(
            'system-modal-opened',
            () => this.close(),
            this
        );

        this.connect('button-press-event', () => {
            this.close();
            return Clutter.EVENT_STOP;
        });

        this._searchEntry.clutter_text.connect('text-changed', () => {
            if (!this._isOpen)
                return;
            this._cancelSearchDebounce();
            this._searchDebounceId = GLib.timeout_add_once(
                GLib.PRIORITY_DEFAULT,
                Timing.SEARCH_DEBOUNCE_MS,
                () => {
                    this._searchDebounceId = 0;
                    if (this._isOpen)
                        this._renderActiveTab(true);
                }
            );
        });

        const handleKey = (_actor, event) => this._onKeyPress(event);
        this.connect('key-press-event', handleKey);
        this._searchEntry.clutter_text.connect('key-press-event', handleKey);
    }

    _onKeyPress(event) {
        if (!this._isOpen)
            return Clutter.EVENT_PROPAGATE;

        const symbol = event.get_key_symbol();
        const state = event.get_state();
        const ctrl = (state & Clutter.ModifierType.CONTROL_MASK) !== 0;
        const alt = (state & Clutter.ModifierType.MOD1_MASK) !== 0;
        const shift = (state & Clutter.ModifierType.SHIFT_MASK) !== 0;

        if (symbol === Clutter.KEY_Escape) {
            if (this._searchEntry.get_text().length > 0)
                this._searchEntry.set_text('');
            else
                this.close();
            return Clutter.EVENT_STOP;
        }

        if (ctrl && (symbol === Clutter.KEY_f || symbol === Clutter.KEY_F)) {
            this._searchEntry.grab_key_focus();
            return Clutter.EVENT_STOP;
        }

        if (ctrl && symbol === Clutter.KEY_1) {
            this._switchTab(TabId.CLIPBOARD);
            return Clutter.EVENT_STOP;
        }
        if (ctrl && symbol === Clutter.KEY_2) {
            this._switchTab(TabId.EMOJI);
            return Clutter.EVENT_STOP;
        }
        if (ctrl && symbol === Clutter.KEY_3) {
            this._switchTab(TabId.SYMBOLS);
            return Clutter.EVENT_STOP;
        }

        if (symbol === Clutter.KEY_Tab || symbol === Clutter.KEY_ISO_Left_Tab ||
            (ctrl && (symbol === Clutter.KEY_Tab || symbol === Clutter.KEY_ISO_Left_Tab))) {
            const order = [TabId.CLIPBOARD, TabId.EMOJI, TabId.SYMBOLS];
            const dir = symbol === Clutter.KEY_ISO_Left_Tab ? -1 : 1;
            const idx = (order.indexOf(this._activeTab) + dir + order.length) % order.length;
            this._switchTab(order[idx]);
            return Clutter.EVENT_STOP;
        }

        if (symbol === Clutter.KEY_Return || symbol === Clutter.KEY_KP_Enter) {
            const item = this._visibleItems[this._selectedIndex];
            if (item)
                item.onActivate({copyOnly: ctrl || shift});
            return Clutter.EVENT_STOP;
        }

        // Clipboard-specific quick actions (Ctrl+P / Alt+P to pin, Delete to remove)
        if (this._activeTab === TabId.CLIPBOARD) {
            const current = this._visibleItems[this._selectedIndex];
            if (current?.entry) {
                if ((ctrl || alt) && (symbol === Clutter.KEY_p || symbol === Clutter.KEY_P)) {
                    this._clipboardManager.togglePin(current.entry.id);
                    return Clutter.EVENT_STOP;
                }
                if (symbol === Clutter.KEY_Delete) {
                    this._clipboardManager.deleteEntry(current.entry.id);
                    return Clutter.EVENT_STOP;
                }
            }
        }

        const isGrid = this._activeTab !== TabId.CLIPBOARD;
        const stepRow = isGrid ? Layout.GRID_COLUMNS : 1;

        if (symbol === Clutter.KEY_Down) {
            this._moveSelection(stepRow);
            return Clutter.EVENT_STOP;
        }
        if (symbol === Clutter.KEY_Up) {
            this._moveSelection(-stepRow);
            return Clutter.EVENT_STOP;
        }

        if (isGrid && this._searchEntry.get_text().length === 0) {
            if (symbol === Clutter.KEY_Right) {
                this._moveSelection(1);
                return Clutter.EVENT_STOP;
            }
            if (symbol === Clutter.KEY_Left) {
                this._moveSelection(-1);
                return Clutter.EVENT_STOP;
            }
        }

        return Clutter.EVENT_PROPAGATE;
    }

    toggle(tabId = TabId.CLIPBOARD) {
        if (this._isOpen) {
            if (this._activeTab !== tabId) {
                this._switchTab(tabId);
                return;
            }
            this.close();
            return;
        }
        this.open(tabId);
    }

    open(tabId = TabId.CLIPBOARD) {
        const monitor =
            Main.layoutManager.focusMonitor ||
            Main.layoutManager.currentMonitor ||
            Main.layoutManager.primaryMonitor;
        const monitorIndex = monitor.index ?? Main.layoutManager.primaryIndex;
        this.set_position(monitor.x, monitor.y);
        this.set_size(monitor.width, monitor.height);

        const scaleFactor = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        if (this._blurEffect)
            this._blurEffect.radius = 14 * scaleFactor;

        // Compute anchor before modal grab steals focus from the active text box
        const focusWindow = global.display.focus_window;
        const {x: panelX, y: panelY} = this._caretLocator.computePopupPosition({
            monitorIndex,
            monitor,
            popupWidth: Layout.POPUP_WIDTH,
            popupHeight: Layout.POPUP_HEIGHT,
            focusWindow,
            smartPosition: this._settings.get_boolean(SettingsKey.POPUP_AT_CURSOR),
        });
        this._panel.set_position(panelX, panelY);
        this._caretLocator.setPaused(true);

        this._isOpen = true;
        this.reactive = true;
        this.visible = true;
        this._disableUnredirect();

        this._searchEntry.set_text('');
        this._syncCaptureButton();
        this._switchTab(tabId);

        if (!this._hasModal) {
            const grab = Main.pushModal(this, {actionMode: Shell.ActionMode.NONE});
            if (grab) {
                this._modalGrab = grab;
                this._hasModal = true;
            }
        }
        this._searchEntry.grab_key_focus();

        this.remove_all_transitions();
        this._panel.remove_all_transitions();
        this._panel.scale_x = 0.96;
        this._panel.scale_y = 0.96;
        this._panel.ease({
            scale_x: 1.0,
            scale_y: 1.0,
            duration: Timing.FADE_IN_MS,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
        });
        this.ease({
            opacity: 255,
            duration: Timing.FADE_IN_MS,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });
    }

    _switchTab(tabId) {
        this._activeTab = tabId;

        for (const [id, btn] of Object.entries(this._tabButtons)) {
            if (id === tabId)
                btn.add_style_class_name('active');
            else
                btn.remove_style_class_name('active');
        }

        this._clearButton.visible = tabId === TabId.CLIPBOARD;
        this._categoryScroll.visible = tabId !== TabId.CLIPBOARD;
        this._pausedBanner.visible =
            tabId === TabId.CLIPBOARD && !this._clipboardManager.isCaptureEnabled();

        if (tabId === TabId.CLIPBOARD)
            this._searchEntry.hint_text = 'Search clipboard…';
        else if (tabId === TabId.EMOJI)
            this._searchEntry.hint_text = 'Search emoji…';
        else
            this._searchEntry.hint_text = 'Search special characters…';

        this._renderCategories();
        this._renderActiveTab(true);
    }

    _renderCategories() {
        this._categoryRow.destroy_all_children();
        if (this._activeTab === TabId.CLIPBOARD)
            return;

        const categories = this._activeTab === TabId.EMOJI
            ? EMOJI_CATEGORIES
            : SYMBOL_CATEGORIES;
        const activeCat = this._activeTab === TabId.EMOJI
            ? this._emojiCategory
            : this._symbolCategory;

        for (const cat of categories) {
            const chip = makeActionButton({
                styleClass: cat.id === activeCat ? 'gwclipb-chip active' : 'gwclipb-chip',
                label: cat.label,
                onClick: () => {
                    if (this._activeTab === TabId.EMOJI)
                        this._emojiCategory = cat.id;
                    else
                        this._symbolCategory = cat.id;
                    this._renderCategories();
                    this._renderActiveTab(true);
                },
            });
            this._categoryRow.add_child(chip);
        }
    }

    _cancelPendingRenders() {
        if (this._gridBatchIdleId) {
            GLib.source_remove(this._gridBatchIdleId);
            this._gridBatchIdleId = 0;
        }
    }

    _cancelSearchDebounce() {
        if (this._searchDebounceId) {
            GLib.source_remove(this._searchDebounceId);
            this._searchDebounceId = 0;
        }
    }

    _renderActiveTab(resetSelection) {
        this._cancelPendingRenders();
        this._contentBox.destroy_all_children();
        this._visibleItems = [];
        this._prevSelectedIndex = -1;
        this._scrollView.vadjustment.value = 0;

        const query = this._searchEntry.get_text().trim().toLowerCase();

        if (this._activeTab === TabId.CLIPBOARD)
            this._renderClipboardList(query);
        else if (this._activeTab === TabId.EMOJI)
            this._renderCharGrid(EMOJI_ITEMS, this._emojiCategory, query, true);
        else
            this._renderCharGrid(SYMBOL_ITEMS, this._symbolCategory, query, false);

        if (resetSelection)
            this._selectedIndex = 0;
        else
            this._selectedIndex = Math.max(0, Math.min(this._visibleItems.length - 1, this._selectedIndex));

        this._updateSelectionVisuals(false);
    }

    _renderClipboardList(query) {
        let entries = this._clipboardManager.getEntries();
        if (query.length > 0) {
            entries = entries.filter(e =>
                (e.type === EntryType.TEXT && e.text.toLowerCase().includes(query)) ||
                (e.type === EntryType.IMAGE && 'image png screenshot'.includes(query))
            );
        }

        if (entries.length === 0) {
            this._contentBox.add_child(new St.Label({
                style_class: 'gwclipb-empty',
                text: query ? 'No matching clipboard items' : 'Clipboard history is empty',
                x_align: Clutter.ActorAlign.CENTER,
            }));
            this._statusLabel.text = this._clipboardManager.isCaptureEnabled()
                ? 'Copy text or images to save them here'
                : 'Capturing is paused — click REC to resume';
            return;
        }

        for (let i = 0; i < entries.length; i++) {
            const entry = entries[i];
            const card = this._createClipboardCard(entry, i);
            this._contentBox.add_child(card);

            const timeStr = formatRelativeTime(entry.timestamp);
            const sizeInfo = entry.type === EntryType.IMAGE
                ? `Image ${entry.width || '?'}×${entry.height || '?'}`
                : `${entry.text.length} chars`;
            const caption = timeStr
                ? `${sizeInfo}  •  ${timeStr}  •  Enter paste, Ctrl+P pin, Del delete`
                : `${sizeInfo}  •  Enter paste, Ctrl+P pin, Del delete`;

            this._visibleItems.push({
                actor: card,
                entry,
                caption,
                onActivate: opts => this._activateClipboardEntry(entry, opts),
            });
        }
    }

    _createClipboardCard(entry, idx) {
        const card = new St.BoxLayout({
            style_class: entry.pinned ? 'gwclipb-card pinned' : 'gwclipb-card',
            orientation: Clutter.Orientation.VERTICAL,
            reactive: true,
            track_hover: true,
            x_expand: true,
        });

        const topRow = new St.BoxLayout({
            style_class: 'gwclipb-card-top',
            orientation: Clutter.Orientation.HORIZONTAL,
            x_expand: true,
        });

        if (entry.type === EntryType.IMAGE) {
            topRow.add_child(this._createImagePreview(entry));
        } else {
            const label = new St.Label({
                style_class: 'gwclipb-card-text',
                text: formatTextPreview(entry.text),
                x_expand: true,
                y_align: Clutter.ActorAlign.CENTER,
            });
            label.clutter_text.line_wrap = true;
            label.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
            label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            topRow.add_child(label);
        }

        const actionsBox = new St.BoxLayout({
            style_class: 'gwclipb-card-actions',
            orientation: Clutter.Orientation.HORIZONTAL,
            y_align: Clutter.ActorAlign.START,
        });

        const pinBtn = makeActionButton({
            styleClass: entry.pinned ? 'gwclipb-icon-btn pinned' : 'gwclipb-icon-btn',
            iconName: 'view-pin-symbolic',
            iconSize: 13,
            onClick: () => this._clipboardManager.togglePin(entry.id),
        });
        const delBtn = makeActionButton({
            styleClass: 'gwclipb-icon-btn',
            iconName: 'window-close-symbolic',
            iconSize: 13,
            onClick: () => this._clipboardManager.deleteEntry(entry.id),
        });

        actionsBox.add_child(pinBtn);
        actionsBox.add_child(delBtn);
        topRow.add_child(actionsBox);
        card.add_child(topRow);

        // Meta strip (timestamp, image dimensions/size, pinned indicator)
        const metaParts = [];
        if (entry.pinned)
            metaParts.push('Pinned');
        if (entry.type === EntryType.IMAGE) {
            if (entry.width && entry.height)
                metaParts.push(`${entry.width} × ${entry.height}`);
            const sz = formatByteSize(entry.byteSize);
            if (sz)
                metaParts.push(sz);
        }
        const ago = formatRelativeTime(entry.timestamp);
        if (ago)
            metaParts.push(ago);

        if (metaParts.length > 0) {
            card.add_child(new St.Label({
                style_class: 'gwclipb-card-meta',
                text: metaParts.join('  •  '),
            }));
        }

        card.connect('notify::hover', () => {
            if (card.hover && this._selectedIndex !== idx) {
                this._selectedIndex = idx;
                this._updateSelectionVisuals(false);
            }
        });
        attachClickHandler(card, () => this._activateClipboardEntry(entry));

        return card;
    }

    _createImagePreview(entry) {
        const path = this._clipboardManager.getImagePath(entry);
        if (!path) {
            return new St.Label({
                style_class: 'gwclipb-card-text',
                text: '(Image unavailable)',
                x_expand: true,
            });
        }

        let w = entry.width || 0;
        let h = entry.height || 0;
        if (w <= 0 || h <= 0) {
            try {
                const [fmt, imgW, imgH] = GdkPixbuf.Pixbuf.get_file_info(path);
                if (fmt && imgW > 0 && imgH > 0) {
                    w = imgW;
                    h = imgH;
                    entry.width = imgW;
                    entry.height = imgH;
                }
            } catch {
                // Fall back to default preview dimensions
            }
        }

        let dispW = 240;
        let dispH = 120;
        if (w > 0 && h > 0) {
            const scale = Math.min(
                Layout.IMAGE_PREVIEW_MAX_W / w,
                Layout.IMAGE_PREVIEW_MAX_H / h,
                1
            );
            dispW = Math.max(48, Math.round(w * scale));
            dispH = Math.max(36, Math.round(h * scale));
        }

        try {
            const uri = GLib.filename_to_uri(path, null).replace(/"/g, '%22');
            const thumb = new St.Widget({
                style_class: 'gwclipb-image-thumb',
                width: dispW,
                height: dispH,
                style: `background-image: url("${uri}"); background-size: contain; background-position: center;`,
            });
            return new St.Bin({
                x_expand: true,
                x_align: Clutter.ActorAlign.START,
                child: thumb,
            });
        } catch {
            return new St.Label({
                style_class: 'gwclipb-card-text',
                text: '(Image preview unavailable)',
                x_expand: true,
            });
        }
    }

    _renderCharGrid(allItems, activeCategory, query, isEmoji) {
        let items = allItems;
        const recentKey = isEmoji ? SettingsKey.RECENT_EMOJIS : SettingsKey.RECENT_SYMBOLS;

        if (activeCategory === 'recent' && query.length === 0) {
            const recents = this._settings.get_strv(recentKey);
            const byChar = new Map(allItems.map(item => [item.char, item]));
            items = recents.map(ch => byChar.get(ch) || {char: ch, name: ch, cat: 'recent'});
        } else if (activeCategory !== 'all' && query.length === 0) {
            items = allItems.filter(item => item.cat === activeCategory);
        }

        if (query.length > 0)
            items = allItems.filter(item => item.name.toLowerCase().includes(query));

        if (items.length === 0) {
            this._contentBox.add_child(new St.Label({
                style_class: 'gwclipb-empty',
                text: activeCategory === 'recent'
                    ? `No recent ${isEmoji ? 'emojis' : 'symbols'} yet`
                    : 'No matching characters',
                x_align: Clutter.ActorAlign.CENTER,
            }));
            this._statusLabel.text = '';
            return;
        }

        const chunkCount = Layout.GRID_BATCH_ROWS * Layout.GRID_COLUMNS;
        let offset = 0;

        const appendChunk = () => {
            const end = Math.min(items.length, offset + chunkCount);
            for (let i = offset; i < end; i += Layout.GRID_COLUMNS) {
                const row = new St.BoxLayout({
                    style_class: 'gwclipb-grid-row',
                    orientation: Clutter.Orientation.HORIZONTAL,
                    x_expand: true,
                });

                const slice = items.slice(i, Math.min(end, i + Layout.GRID_COLUMNS));
                for (const item of slice) {
                    const idx = this._visibleItems.length;
                    const tile = new St.Bin({
                        style_class: isEmoji ? 'gwclipb-tile emoji' : 'gwclipb-tile symbol',
                        child: new St.Label({
                            text: item.char,
                            x_align: Clutter.ActorAlign.CENTER,
                            y_align: Clutter.ActorAlign.CENTER,
                        }),
                        reactive: true,
                        track_hover: true,
                        x_expand: true,
                    });

                    attachClickHandler(tile, () => this._activateCharacter(item, isEmoji));
                    tile.connect('notify::hover', () => {
                        if (tile.hover && this._selectedIndex !== idx) {
                            this._selectedIndex = idx;
                            this._updateSelectionVisuals(false);
                        }
                    });

                    row.add_child(tile);
                    this._visibleItems.push({
                        actor: tile,
                        caption: `${item.char}  ${item.name}  •  ${formatCodepoints(item.char)}`,
                        onActivate: opts => this._activateCharacter(item, isEmoji, opts),
                    });
                }

                for (let pad = slice.length; pad < Layout.GRID_COLUMNS; pad++)
                    row.add_child(new St.Widget({x_expand: true}));

                this._contentBox.add_child(row);
            }

            offset = end;
            if (offset < items.length)
                return GLib.SOURCE_CONTINUE;
            this._gridBatchIdleId = 0;
            return GLib.SOURCE_REMOVE;
        };

        // Render viewport-filling batch synchronously, then stream remaining rows on idle
        appendChunk();
        if (offset < items.length) {
            this._gridBatchIdleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                if (!this._isOpen) {
                    this._gridBatchIdleId = 0;
                    return GLib.SOURCE_REMOVE;
                }
                return appendChunk();
            });
        }
    }

    _moveSelection(delta) {
        if (this._visibleItems.length === 0)
            return;
        const next = Math.max(
            0,
            Math.min(this._visibleItems.length - 1, this._selectedIndex + delta)
        );
        if (next === this._selectedIndex)
            return;
        this._selectedIndex = next;
        this._updateSelectionVisuals(true);
    }

    _updateSelectionVisuals(scrollIntoView) {
        if (this._prevSelectedIndex >= 0 && this._prevSelectedIndex !== this._selectedIndex)
            this._visibleItems[this._prevSelectedIndex]?.actor.remove_style_class_name('selected');

        const current = this._visibleItems[this._selectedIndex];
        if (current) {
            current.actor.add_style_class_name('selected');
            this._prevSelectedIndex = this._selectedIndex;
            this._statusLabel.text = current.caption || '';
            if (scrollIntoView)
                this._ensureActorVisible(current.actor);
        } else {
            this._prevSelectedIndex = -1;
            if (this._activeTab !== TabId.CLIPBOARD)
                this._statusLabel.text = '';
        }
    }

    _ensureActorVisible(actor) {
        const vadj = this._scrollView.vadjustment;
        const [, actorY] = actor.get_transformed_position();
        const [, boxY] = this._contentBox.get_transformed_position();
        const relTop = actorY - boxY;
        const relBottom = relTop + actor.height;

        if (relTop < vadj.value)
            vadj.value = Math.max(0, relTop - 6);
        else if (relBottom > vadj.value + vadj.page_size)
            vadj.value = Math.max(0, relBottom - vadj.page_size + 6);
    }

    _activateClipboardEntry(entry, {copyOnly = false} = {}) {
        this._clipboardManager.copyEntryToClipboard(entry);
        if (copyOnly) {
            this._statusLabel.text = 'Copied to clipboard';
            return;
        }
        this.close();
        this._pasteHelper.schedulePaste();
    }

    _activateCharacter(item, isEmoji, {copyOnly = false} = {}) {
        this._recordRecentChar(
            item.char,
            isEmoji ? SettingsKey.RECENT_EMOJIS : SettingsKey.RECENT_SYMBOLS
        );
        this._clipboardManager.copyTextToClipboard(item.char, {addToHistory: true});
        if (copyOnly) {
            this._statusLabel.text = `Copied ${item.char} to clipboard`;
            return;
        }
        this.close();
        this._pasteHelper.schedulePaste();
    }

    _recordRecentChar(ch, settingsKey) {
        const current = this._settings.get_strv(settingsKey);
        const next = [ch, ...current.filter(e => e !== ch)].slice(0, Layout.MAX_RECENT_ITEMS);
        this._settings.set_strv(settingsKey, next);
    }

    close() {
        if (!this._isOpen)
            return;

        this._isOpen = false;
        this.reactive = false;
        this._cancelSearchDebounce();
        this._cancelPendingRenders();
        this._releaseModal();
        this._caretLocator.setPaused(false);

        this.remove_all_transitions();
        this.ease({
            opacity: 0,
            duration: Timing.FADE_OUT_MS,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete: () => {
                if (!this._isOpen) {
                    this.visible = false;
                    this._enableUnredirect();
                }
            },
        });
    }

    _disableUnredirect() {
        if (this._unredirectDisabled)
            return;
        global.compositor.disable_unredirect();
        this._unredirectDisabled = true;
    }

    _enableUnredirect() {
        if (!this._unredirectDisabled)
            return;
        global.compositor.enable_unredirect();
        this._unredirectDisabled = false;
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
        this._cancelSearchDebounce();
        this._cancelPendingRenders();
        this._unsubClipboard?.();
        this._unsubClipboard = null;
        this._caretLocator?.destroy();
        this._caretLocator = null;
        Main.layoutManager.disconnectObject(this);
        this._releaseModal();
        this._enableUnredirect();
        super.destroy();
    }
});
