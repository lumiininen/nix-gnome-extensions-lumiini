import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import St from 'gi://St';

import {EntryType, SettingsKey} from './constants.js';

const IMAGE_MIME_TYPES = [
    {mime: 'image/png', ext: 'png'},
    {mime: 'image/jpeg', ext: 'jpg'},
    {mime: 'image/webp', ext: 'webp'},
];

/**
 * Monitors GNOME Shell's clipboard via Meta.Selection + St.Clipboard, persists
 * text & image history + pinned items to ~/.local/share/gwclipb/, and provides
 * deduplication, pinning, deletion, and clearing of unpinned entries.
 */
export class ClipboardManager {
    /**
     * @param {import('gi://Gio').default.Settings} settings
     */
    constructor(settings) {
        this._settings = settings;
        this._clipboard = St.Clipboard.get_default();
        this._selection = global.display.get_selection();
        this._selectionChangedId = 0;
        this._initialSyncId = 0;
        this._enabled = false;
        this._captureSeq = 0;
        this._suppressHash = null;
        this._listeners = new Set();

        const baseDir = GLib.build_filenamev([GLib.get_user_data_dir(), 'gwclipb']);
        this._imagesDir = GLib.build_filenamev([baseDir, 'images']);
        this._historyPath = GLib.build_filenamev([baseDir, 'history.json']);
        GLib.mkdir_with_parents(this._imagesDir, 0o700);

        /** @type {Array<object>} */
        this._entries = [];
        this._loadFromDisk();
    }

    enable() {
        this._enabled = true;
        this._selectionChangedId = this._selection.connect(
            'owner-changed',
            (_sel, selectionType) => {
                if (selectionType === Meta.SelectionType.SELECTION_CLIPBOARD)
                    this._onClipboardChanged();
            }
        );

        // Capture any item already sitting in the system clipboard when enabled
        this._initialSyncId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._initialSyncId = 0;
            if (this._enabled)
                this._onClipboardChanged();
            return GLib.SOURCE_REMOVE;
        });
    }

    _sha256(bytes) {
        return GLib.compute_checksum_for_bytes(GLib.ChecksumType.SHA256, bytes);
    }

    onChanged(listener) {
        this._listeners.add(listener);
        return () => this._listeners.delete(listener);
    }

    _notifyListeners() {
        for (const listener of this._listeners)
            listener();
    }

    /**
     * Returns entries sorted with pinned items first, then newest first.
     *
     * @returns {Array<object>}
     */
    getEntries() {
        const pinned = this._entries.filter(e => e.pinned);
        const unpinned = this._entries.filter(e => !e.pinned);
        return [...pinned, ...unpinned];
    }

    getImagePath(entry) {
        if (!entry?.imageFile)
            return null;
        return GLib.build_filenamev([this._imagesDir, entry.imageFile]);
    }

    /**
     * Writes an existing entry (text or image) or arbitrary text back to the system clipboard.
     *
     * @param {object} entry
     */
    copyEntryToClipboard(entry) {
        if (!entry)
            return;

        this._suppressHash = entry.hash || null;

        if (entry.type === EntryType.IMAGE) {
            const path = this.getImagePath(entry);
            if (!path)
                return;
            try {
                const file = Gio.File.new_for_path(path);
                const [ok, contents] = file.load_contents(null);
                if (ok && contents.length > 0) {
                    this._clipboard.set_content(
                        St.ClipboardType.CLIPBOARD,
                        entry.mimeType || 'image/png',
                        GLib.Bytes.new(contents)
                    );
                    this._promoteEntry(entry);
                }
            } catch (e) {
                console.error(`GWClipb: failed to load image ${path}: ${e.message}`);
            }
            return;
        }

        if (typeof entry.text === 'string') {
            this._clipboard.set_text(St.ClipboardType.CLIPBOARD, entry.text);
            this._promoteEntry(entry);
        }
    }

    /**
     * Copies plain text (e.g. an emoji or special character) to the clipboard.
     *
     * @param {string} text
     * @param {{addToHistory?: boolean}} [options]
     */
    copyTextToClipboard(text, {addToHistory = true} = {}) {
        if (!text)
            return;
        const bytes = GLib.Bytes.new(new TextEncoder().encode(text));
        const hash = this._sha256(bytes);

        if (addToHistory)
            this._upsertTextEntry(text, hash);

        this._suppressHash = hash;
        this._clipboard.set_text(St.ClipboardType.CLIPBOARD, text);
    }

    _promoteEntry(entry) {
        const idx = this._entries.indexOf(entry);
        if (idx > 0) {
            this._entries.splice(idx, 1);
            entry.timestamp = Date.now();
            this._entries.unshift(entry);
            this._saveToDisk();
            this._notifyListeners();
        }
    }

    togglePin(id) {
        const entry = this._entries.find(e => e.id === id);
        if (!entry)
            return;
        entry.pinned = !entry.pinned;
        this._saveToDisk();
        this._notifyListeners();
    }

    deleteEntry(id) {
        const idx = this._entries.findIndex(e => e.id === id);
        if (idx === -1)
            return;
        const [removed] = this._entries.splice(idx, 1);
        this._deleteImageFile(removed);
        this._saveToDisk();
        this._notifyListeners();
    }

    clearUnpinned() {
        const kept = [];
        for (const entry of this._entries) {
            if (entry.pinned)
                kept.push(entry);
            else
                this._deleteImageFile(entry);
        }
        this._entries = kept;
        this._saveToDisk();
        this._notifyListeners();
    }

    _onClipboardChanged() {
        if (!this._enabled)
            return;

        const seq = ++this._captureSeq;
        let mimetypes = [];
        try {
            mimetypes = typeof this._clipboard.get_mimetypes === 'function'
                ? this._clipboard.get_mimetypes(St.ClipboardType.CLIPBOARD)
                : this._selection.get_mimetypes(Meta.SelectionType.SELECTION_CLIPBOARD);
        } catch {
            mimetypes = [];
        }

        if (this._settings.get_boolean(SettingsKey.IGNORE_PASSWORDS) &&
            mimetypes.includes('x-kde-passwordManagerHint'))
            return;

        if (this._settings.get_boolean(SettingsKey.CAPTURE_IMAGES)) {
            const imgSpec = IMAGE_MIME_TYPES.find(spec => mimetypes.includes(spec.mime));
            if (imgSpec) {
                this._clipboard.get_content(
                    St.ClipboardType.CLIPBOARD,
                    imgSpec.mime,
                    (_cb, bytes) => {
                        if (!this._enabled || seq !== this._captureSeq || !bytes)
                            return;
                        const data = bytes.get_data();
                        if (!data || data.length === 0)
                            return;
                        this._recordImage(bytes, data, imgSpec);
                    }
                );
                return;
            }
        }

        this._clipboard.get_text(St.ClipboardType.CLIPBOARD, (_cb, text) => {
            if (!this._enabled || seq !== this._captureSeq || !text)
                return;
            if (text.length === 0)
                return;
            this._recordText(text);
        });
    }

    _recordText(text) {
        const bytes = GLib.Bytes.new(new TextEncoder().encode(text));
        const hash = this._sha256(bytes);

        if (this._suppressHash === hash) {
            this._suppressHash = null;
            return;
        }
        this._suppressHash = null;

        this._upsertTextEntry(text, hash);
    }

    _upsertTextEntry(text, hash) {
        const existingIdx = this._entries.findIndex(
            e => e.type === EntryType.TEXT && e.hash === hash
        );
        if (existingIdx !== -1) {
            const [existing] = this._entries.splice(existingIdx, 1);
            existing.timestamp = Date.now();
            this._entries.unshift(existing);
        } else {
            this._entries.unshift({
                id: `${Date.now()}-${Math.floor(Math.random() * 10000)}`,
                type: EntryType.TEXT,
                text,
                hash,
                pinned: false,
                timestamp: Date.now(),
            });
        }

        this._trimHistory();
        this._saveToDisk();
        this._notifyListeners();
    }

    _recordImage(bytes, rawData, imgSpec) {
        const hash = this._sha256(bytes);

        if (this._suppressHash === hash) {
            this._suppressHash = null;
            return;
        }
        this._suppressHash = null;

        const existingIdx = this._entries.findIndex(
            e => e.type === EntryType.IMAGE && e.hash === hash
        );
        if (existingIdx !== -1) {
            const [existing] = this._entries.splice(existingIdx, 1);
            existing.timestamp = Date.now();
            this._entries.unshift(existing);
            this._trimHistory();
            this._saveToDisk();
            this._notifyListeners();
            return;
        }

        const id = `${Date.now()}-${Math.floor(Math.random() * 10000)}`;
        const imageFile = `img-${id}.${imgSpec.ext}`;
        const path = GLib.build_filenamev([this._imagesDir, imageFile]);

        try {
            const file = Gio.File.new_for_path(path);
            file.replace_contents(rawData, null, false, Gio.FileCreateFlags.PRIVATE, null);

            let width = 0;
            let height = 0;
            try {
                const pixbuf = GdkPixbuf.Pixbuf.new_from_file(path);
                width = pixbuf.get_width();
                height = pixbuf.get_height();
            } catch {
                // Dimensions are optional metadata
            }

            this._entries.unshift({
                id,
                type: EntryType.IMAGE,
                imageFile,
                mimeType: imgSpec.mime,
                width,
                height,
                hash,
                pinned: false,
                timestamp: Date.now(),
            });

            this._trimHistory();
            this._saveToDisk();
            this._notifyListeners();
        } catch (e) {
            console.error(`GWClipb: failed to store clipboard image: ${e.message}`);
        }
    }

    _trimHistory() {
        const maxUnpinned = this._settings.get_int(SettingsKey.MAX_HISTORY);
        let unpinnedCount = 0;
        const kept = [];

        for (const entry of this._entries) {
            if (entry.pinned) {
                kept.push(entry);
            } else if (unpinnedCount < maxUnpinned) {
                kept.push(entry);
                unpinnedCount++;
            } else {
                this._deleteImageFile(entry);
            }
        }

        this._entries = kept;
    }

    _deleteImageFile(entry) {
        const path = this.getImagePath(entry);
        if (!path)
            return;
        try {
            const file = Gio.File.new_for_path(path);
            if (file.query_exists(null))
                file.delete(null);
        } catch {
            // Ignore already-deleted files
        }
    }

    _loadFromDisk() {
        try {
            const file = Gio.File.new_for_path(this._historyPath);
            if (!file.query_exists(null))
                return;
            const [ok, contents] = file.load_contents(null);
            if (!ok)
                return;
            const parsed = JSON.parse(new TextDecoder().decode(contents));
            if (Array.isArray(parsed)) {
                this._entries = parsed.filter(entry => {
                    if (!entry || !entry.id)
                        return false;
                    if (entry.type === EntryType.IMAGE) {
                        const imgPath = this.getImagePath(entry);
                        return imgPath && Gio.File.new_for_path(imgPath).query_exists(null);
                    }
                    return entry.type === EntryType.TEXT && typeof entry.text === 'string';
                });
            }
        } catch (e) {
            console.error(`GWClipb: failed to load history: ${e.message}`);
            this._entries = [];
        }
    }

    _saveToDisk() {
        try {
            const file = Gio.File.new_for_path(this._historyPath);
            const payload = new TextEncoder().encode(JSON.stringify(this._entries));
            file.replace_contents(payload, null, false, Gio.FileCreateFlags.PRIVATE, null);
        } catch (e) {
            console.error(`GWClipb: failed to save history: ${e.message}`);
        }
    }

    destroy() {
        this._enabled = false;
        this._captureSeq++;
        if (this._initialSyncId) {
            GLib.source_remove(this._initialSyncId);
            this._initialSyncId = 0;
        }
        if (this._selection && this._selectionChangedId) {
            this._selection.disconnect(this._selectionChangedId);
            this._selectionChangedId = 0;
        }
        this._listeners.clear();
        this._selection = null;
        this._clipboard = null;
        this._settings = null;
    }
}
