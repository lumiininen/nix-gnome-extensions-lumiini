import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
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

function makeActionButton({styleClass, iconName, iconSize = 14, label = null, onClick}) {
    const child = label
        ? new St.Label({text: label, y_align: Clutter.ActorAlign.CENTER})
        : new St.Icon({icon_name: iconName, icon_size: iconSize});

    const btn = new St.Bin({
        style_class: styleClass,
        child,
        reactive: true,
        track_hover: true,
        can_focus: false,
        y_align: Clutter.ActorAlign.CENTER,
    });

    let pressed = false;
    btn.connect('button-press-event', (_actor, event) => {
        if (event.get_button() === Clutter.BUTTON_PRIMARY)
            pressed = true;
        return Clutter.EVENT_STOP;
    });
    btn.connect('button-release-event', (_actor, event) => {
        const wasPressed = pressed;
        pressed = false;
        if (wasPressed && event.get_button() === Clutter.BUTTON_PRIMARY)
            onClick?.();
        return Clutter.EVENT_STOP;
    });
    btn.connect('leave-event', () => {
        pressed = false;
        return Clutter.EVENT_PROPAGATE;
    });

    return btn;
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

        this._activeTab = TabId.CLIPBOARD;
        this._emojiCategory = 'all';
        this._symbolCategory = 'all';
        this._selectedIndex = 0;

        /** @type {Array<{actor: Clutter.Actor, onActivate: () => void, caption?: string}>} */
        this._visibleItems = [];

        this._buildUI();
        this._bindEvents();

        this._unsubClipboard = this._clipboardManager.onChanged(() => {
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

        // --- Header: GTK4 ViewSwitcher-style Tabs + Clear All ---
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
            let pressed = false;
            btn.connect('button-press-event', (_a, ev) => {
                if (ev.get_button() === Clutter.BUTTON_PRIMARY)
                    pressed = true;
                return Clutter.EVENT_STOP;
            });
            btn.connect('button-release-event', (_a, ev) => {
                const was = pressed;
                pressed = false;
                if (was && ev.get_button() === Clutter.BUTTON_PRIMARY)
                    this._switchTab(tab.id);
                return Clutter.EVENT_STOP;
            });
            btn.connect('leave-event', () => {
                pressed = false;
                return Clutter.EVENT_PROPAGATE;
            });

            this._tabButtons[tab.id] = btn;
            this._tabStrip.add_child(btn);
        }
        this._headerBar.add_child(this._tabStrip);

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
            if (this._isOpen)
                this._renderActiveTab(true);
        });

        const handleKey = (_actor, event) => this._onKeyPress(event);
        this.connect('key-press-event', handleKey);
        this._searchEntry.clutter_text.connect('key-press-event', handleKey);
    }

    _onKeyPress(event) {
        if (!this._isOpen)
            return Clutter.EVENT_PROPAGATE;

        const symbol = event.get_key_symbol();
        const ctrl = (event.get_state() & Clutter.ModifierType.CONTROL_MASK) !== 0;

        if (symbol === Clutter.KEY_Escape) {
            this.close();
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
                item.onActivate();
            return Clutter.EVENT_STOP;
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

        // Allow Left/Right navigation in Emoji/Symbols grid when search bar is empty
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
        const monitorIndex = Main.layoutManager.currentIndex ?? Main.layoutManager.primaryIndex;
        const monitor = Main.layoutManager.monitors[monitorIndex] || Main.layoutManager.primaryMonitor;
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

    _renderActiveTab(resetSelection) {
        this._contentBox.destroy_all_children();
        this._visibleItems = [];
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
                e.type === EntryType.TEXT && e.text.toLowerCase().includes(query)
            );
        }

        if (entries.length === 0) {
            this._contentBox.add_child(new St.Label({
                style_class: 'gwclipb-empty',
                text: query ? 'No matching clipboard items' : 'Clipboard history is empty',
                x_align: Clutter.ActorAlign.CENTER,
            }));
            this._statusLabel.text = 'Copy text or images to save them here';
            return;
        }

        for (const entry of entries) {
            const card = this._createClipboardCard(entry);
            this._contentBox.add_child(card);
            this._visibleItems.push({
                actor: card,
                caption: entry.type === EntryType.IMAGE
                    ? `Image (${entry.width || '?'}×${entry.height || '?'})`
                    : `${entry.text.length} chars`,
                onActivate: () => this._activateClipboardEntry(entry),
            });
        }
    }

    _createClipboardCard(entry) {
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
            const thumb = this._createImagePreview(entry);
            topRow.add_child(thumb);
        } else {
            const previewText = entry.text.replace(/\s+/g, ' ').trim().slice(0, 240);
            const label = new St.Label({
                style_class: 'gwclipb-card-text',
                text: previewText || '(whitespace)',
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

        if (entry.type === EntryType.IMAGE) {
            card.add_child(new St.Label({
                style_class: 'gwclipb-card-meta',
                text: entry.width && entry.height
                    ? `Image  •  ${entry.width} × ${entry.height}`
                    : 'Image',
            }));
        }

        let pressed = false;
        card.connect('button-press-event', (_actor, event) => {
            if (event.get_button() === Clutter.BUTTON_PRIMARY)
                pressed = true;
            return Clutter.EVENT_STOP;
        });
        card.connect('button-release-event', (_actor, event) => {
            const was = pressed;
            pressed = false;
            if (was && event.get_button() === Clutter.BUTTON_PRIMARY)
                this._activateClipboardEntry(entry);
            return Clutter.EVENT_STOP;
        });
        card.connect('leave-event', () => {
            pressed = false;
            return Clutter.EVENT_PROPAGATE;
        });

        return card;
    }

    _createImagePreview(entry) {
        const path = this._clipboardManager.getImagePath(entry);
        try {
            const pixbuf = GdkPixbuf.Pixbuf.new_from_file_at_scale(
                path,
                Layout.IMAGE_PREVIEW_MAX_W,
                Layout.IMAGE_PREVIEW_MAX_H,
                true
            );
            const w = pixbuf.get_width();
            const h = pixbuf.get_height();
            const format = pixbuf.get_has_alpha()
                ? Cogl.PixelFormat.RGBA_8888
                : Cogl.PixelFormat.RGB_888;
            const bytes = GLib.Bytes.new(pixbuf.get_pixels());
            const content = St.ImageContent.new_with_preferred_size(w, h);
            const coglContext =
                global.stage?.context?.get_backend?.()?.get_cogl_context?.() ??
                Clutter.get_default_backend?.()?.get_cogl_context?.();

            if (content.set_bytes.length === 6 && coglContext)
                content.set_bytes(coglContext, bytes, format, w, h, pixbuf.get_rowstride());
            else
                content.set_bytes(bytes, format, w, h, pixbuf.get_rowstride());

            return new St.Bin({
                style_class: 'gwclipb-image-thumb',
                width: w,
                height: h,
                content,
                x_expand: true,
                x_align: Clutter.ActorAlign.START,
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

        if (isEmoji && activeCategory === 'recent' && query.length === 0) {
            const recents = this._settings.get_strv(SettingsKey.RECENT_EMOJIS);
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
                text: isEmoji && activeCategory === 'recent'
                    ? 'No recent emojis yet'
                    : 'No matching characters',
                x_align: Clutter.ActorAlign.CENTER,
            }));
            this._statusLabel.text = '';
            return;
        }

        for (let i = 0; i < items.length; i += Layout.GRID_COLUMNS) {
            const row = new St.BoxLayout({
                style_class: 'gwclipb-grid-row',
                orientation: Clutter.Orientation.HORIZONTAL,
                x_expand: true,
            });

            const slice = items.slice(i, i + Layout.GRID_COLUMNS);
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

                let pressed = false;
                tile.connect('button-press-event', (_a, ev) => {
                    if (ev.get_button() === Clutter.BUTTON_PRIMARY)
                        pressed = true;
                    return Clutter.EVENT_STOP;
                });
                tile.connect('button-release-event', (_a, ev) => {
                    const was = pressed;
                    pressed = false;
                    if (was && ev.get_button() === Clutter.BUTTON_PRIMARY)
                        this._activateCharacter(item, isEmoji);
                    return Clutter.EVENT_STOP;
                });
                tile.connect('notify::hover', () => {
                    if (tile.hover) {
                        this._selectedIndex = idx;
                        this._updateSelectionVisuals(false);
                    }
                });
                tile.connect('leave-event', () => {
                    pressed = false;
                    return Clutter.EVENT_PROPAGATE;
                });

                row.add_child(tile);
                this._visibleItems.push({
                    actor: tile,
                    caption: `${item.char}  ${item.name}`,
                    onActivate: () => this._activateCharacter(item, isEmoji),
                });
            }

            // Pad partial trailing row so grid columns stay even
            for (let pad = slice.length; pad < Layout.GRID_COLUMNS; pad++) {
                row.add_child(new St.Widget({x_expand: true}));
            }

            this._contentBox.add_child(row);
        }
    }

    _moveSelection(delta) {
        if (this._visibleItems.length === 0)
            return;
        this._selectedIndex = Math.max(
            0,
            Math.min(this._visibleItems.length - 1, this._selectedIndex + delta)
        );
        this._updateSelectionVisuals(true);
    }

    _updateSelectionVisuals(scrollIntoView) {
        for (let i = 0; i < this._visibleItems.length; i++) {
            const {actor} = this._visibleItems[i];
            if (i === this._selectedIndex)
                actor.add_style_class_name('selected');
            else
                actor.remove_style_class_name('selected');
        }

        const current = this._visibleItems[this._selectedIndex];
        if (current) {
            this._statusLabel.text = current.caption || '';
            if (scrollIntoView)
                this._ensureActorVisible(current.actor);
        } else {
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

    _activateClipboardEntry(entry) {
        this._clipboardManager.copyEntryToClipboard(entry);
        this.close();
        this._pasteHelper.schedulePaste();
    }

    _activateCharacter(item, isEmoji) {
        if (isEmoji)
            this._recordRecentEmoji(item.char);
        this._clipboardManager.copyTextToClipboard(item.char, {addToHistory: true});
        this.close();
        this._pasteHelper.schedulePaste();
    }

    _recordRecentEmoji(ch) {
        const current = this._settings.get_strv(SettingsKey.RECENT_EMOJIS);
        const next = [ch, ...current.filter(e => e !== ch)].slice(0, Layout.MAX_RECENT_EMOJIS);
        this._settings.set_strv(SettingsKey.RECENT_EMOJIS, next);
    }

    close() {
        if (!this._isOpen)
            return;

        this._isOpen = false;
        this.reactive = false;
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
