import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import St from 'gi://St';

import {EntryType, SettingsKey, Timing} from './constants.js';

// Guard GNOME Shell's JS heap & disk against accidentally huge clipboard payloads
const MAX_TEXT_CHARS = 512 * 1024;
const MAX_IMAGE_BYTES = 16 * 1024 * 1024;

function replaceFileBytesAsync(file, bytes) {
    return new Promise((resolve, reject) => {
        file.replace_contents_bytes_async(
            bytes,
            null,
            false,
            Gio.FileCreateFlags.PRIVATE,
            null,
            (target, res) => {
                try {
                    resolve(target.replace_contents_finish(res));
                } catch (e) {
                    reject(e);
                }
            }
        );
    });
}

function transferSelectionAsync(selection, selectionType, mime, outStream) {
    return new Promise((resolve, reject) => {
        selection.transfer_async(selectionType, mime, -1, outStream, null, (sel, res) => {
            try {
                resolve(sel.transfer_finish(res));
            } catch (e) {
                reject(e);
            }
        });
    });
}

const IMAGE_MIME_PRIORITY = [
    {mime: 'image/png', ext: 'png'},
    {mime: 'image/x-png', ext: 'png'},
    {mime: 'image/webp', ext: 'webp'},
    {mime: 'image/jpeg', ext: 'jpg'},
    {mime: 'image/jpg', ext: 'jpg'},
    {mime: 'image/bmp', ext: 'bmp'},
    {mime: 'image/tiff', ext: 'tiff'},
    {mime: 'image/gif', ext: 'gif'},
];

function bytesToUint8Array(bytes) {
    if (!bytes)
        return null;
    if (typeof bytes.toArray === 'function')
        return bytes.toArray();
    return bytes.get_data();
}

/**
 * Monitors GNOME Shell's clipboard via Meta.Selection + St.Clipboard, persists
 * text & image history + pinned items to ~/.local/share/gwclipb/, and provides
 * deduplication, capture pause/resume, pinning, deletion, and clearing.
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
        this._captureEnabledId = 0;
        this._captureDebounceId = 0;
        this._initialSyncId = 0;
        this._saveDebounceId = 0;
        this._dirtySave = false;
        this._enabled = false;
        this._captureSeq = 0;
        this._suppressHashes = new Set();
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
                    this._scheduleCapture();
            }
        );

        this._captureEnabledId = this._settings.connect(
            `changed::${SettingsKey.CAPTURE_ENABLED}`,
            () => {
                this._notifyListeners();
                if (this.isCaptureEnabled())
                    this._scheduleCapture();
            }
        );

        // Capture any item already sitting in the system clipboard at startup
        this._initialSyncId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._initialSyncId = 0;
            if (this._enabled)
                this._scheduleCapture();
            return GLib.SOURCE_REMOVE;
        });
    }

    isCaptureEnabled() {
        return this._settings?.get_boolean(SettingsKey.CAPTURE_ENABLED) ?? true;
    }

    setCaptureEnabled(enabled) {
        this._settings?.set_boolean(SettingsKey.CAPTURE_ENABLED, Boolean(enabled));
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
     * Writes an existing entry (text or image) back to the system clipboard.
     *
     * @param {object} entry
     */
    copyEntryToClipboard(entry) {
        if (!entry)
            return;

        if (entry.type === EntryType.IMAGE) {
            const path = this.getImagePath(entry);
            if (!path)
                return;
            try {
                const file = Gio.File.new_for_path(path);
                const [ok, contents] = file.load_contents(null);
                if (ok && contents.length > 0) {
                    const bytes = GLib.Bytes.new(contents);
                    const fileHash = this._sha256(bytes);
                    this._markSuppressed(entry.hash);
                    this._markSuppressed(fileHash);
                    this._clipboard.set_content(
                        St.ClipboardType.CLIPBOARD,
                        entry.mimeType || 'image/png',
                        bytes
                    );
                    this._promoteEntry(entry);
                }
            } catch (e) {
                console.error(`GWClipb: failed to load image ${path}: ${e.message}`);
            }
            return;
        }

        if (typeof entry.text === 'string') {
            const bytes = GLib.Bytes.new(new TextEncoder().encode(entry.text));
            this._markSuppressed(entry.hash || this._sha256(bytes));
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

        this._markSuppressed(hash);
        this._clipboard.set_text(St.ClipboardType.CLIPBOARD, text);
    }

    _markSuppressed(hash) {
        if (!hash)
            return;
        this._suppressHashes.add(hash);
        if (this._suppressHashes.size > 8) {
            const oldest = this._suppressHashes.values().next().value;
            this._suppressHashes.delete(oldest);
        }
    }

    _consumeSuppressed(hash) {
        if (!this._suppressHashes.has(hash))
            return false;
        this._suppressHashes.delete(hash);
        return true;
    }

    _promoteEntry(entry) {
        const idx = this._entries.indexOf(entry);
        if (idx > 0) {
            this._entries.splice(idx, 1);
            entry.timestamp = Date.now();
            this._entries.unshift(entry);
            this._scheduleSaveToDisk();
            this._notifyListeners();
        }
    }

    togglePin(id) {
        const entry = this._entries.find(e => e.id === id);
        if (!entry)
            return;
        entry.pinned = !entry.pinned;
        this._scheduleSaveToDisk();
        this._notifyListeners();
    }

    deleteEntry(id) {
        const idx = this._entries.findIndex(e => e.id === id);
        if (idx === -1)
            return;
        const [removed] = this._entries.splice(idx, 1);
        this._deleteImageFile(removed);
        this._scheduleSaveToDisk();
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
        this._scheduleSaveToDisk();
        this._notifyListeners();
    }

    _scheduleCapture() {
        if (!this._enabled || !this.isCaptureEnabled())
            return;

        if (this._captureDebounceId) {
            GLib.source_remove(this._captureDebounceId);
            this._captureDebounceId = 0;
        }

        // Wayland clients often emit bursty owner-changed notifications while populating targets
        this._captureDebounceId = GLib.timeout_add_once(
            GLib.PRIORITY_DEFAULT,
            Timing.CAPTURE_DEBOUNCE_MS,
            () => {
                this._captureDebounceId = 0;
                this._captureClipboard();
            }
        );
    }

    _collectMimetypes() {
        const rawList = [];
        try {
            const selMimes = this._selection.get_mimetypes(Meta.SelectionType.SELECTION_CLIPBOARD);
            if (Array.isArray(selMimes))
                rawList.push(...selMimes);
        } catch {
            // Selection may be empty
        }
        if (rawList.length === 0 && typeof this._clipboard.get_mimetypes === 'function') {
            try {
                const cbMimes = this._clipboard.get_mimetypes(St.ClipboardType.CLIPBOARD);
                if (Array.isArray(cbMimes))
                    rawList.push(...cbMimes);
            } catch {
                // Fallback safely
            }
        }

        const normalizedToRaw = new Map();
        for (const raw of rawList) {
            if (typeof raw !== 'string')
                continue;
            const norm = raw.split(';')[0].trim().toLowerCase();
            if (norm && !normalizedToRaw.has(norm))
                normalizedToRaw.set(norm, raw);
        }
        return normalizedToRaw;
    }

    async _captureClipboard() {
        if (!this._enabled || !this.isCaptureEnabled())
            return;

        const seq = ++this._captureSeq;
        const mimeMap = this._collectMimetypes();

        if (this._settings.get_boolean(SettingsKey.IGNORE_PASSWORDS) &&
            mimeMap.has('x-kde-passwordmanagerhint'))
            return;

        const captureImages = this._settings.get_boolean(SettingsKey.CAPTURE_IMAGES);
        if (captureImages) {
            const candidateRawMimes = [];
            for (const spec of IMAGE_MIME_PRIORITY) {
                const raw = mimeMap.get(spec.mime);
                if (raw)
                    candidateRawMimes.push({raw, ext: spec.ext, norm: spec.mime});
            }

            // If MIME discovery returned empty, probe PNG directly before falling back to text
            if (mimeMap.size === 0)
                candidateRawMimes.push({raw: 'image/png', ext: 'png', norm: 'image/png'});

            if (candidateRawMimes.length > 0) {
                const captured = await this._tryCaptureImageCandidates(candidateRawMimes, seq);
                if (captured || seq !== this._captureSeq || !this._enabled)
                    return;
            }
        }

        this._clipboard.get_text(St.ClipboardType.CLIPBOARD, (_cb, text) => {
            if (!this._enabled || seq !== this._captureSeq || !text || text.length === 0)
                return;
            if (text.length > MAX_TEXT_CHARS)
                return;
            this._recordText(text);
        });
    }

    async _tryCaptureImageCandidates(candidates, seq) {
        for (const spec of candidates) {
            if (!this._enabled || seq !== this._captureSeq)
                return false;
            const bytes = await this._readSelectionBytes(spec.raw);
            if (!this._enabled || seq !== this._captureSeq)
                return false;
            const rawData = bytesToUint8Array(bytes);
            if (rawData && rawData.length > 0) {
                if (rawData.length > MAX_IMAGE_BYTES)
                    return false;
                const ok = await this._recordImage(bytes, rawData, spec);
                if (ok)
                    return true;
            }
        }
        return false;
    }

    _readSelectionBytes(mime) {
        return new Promise(resolve => {
            let settled = false;
            const finish = async result => {
                if (settled)
                    return;
                settled = true;
                const arr = bytesToUint8Array(result);
                if (arr && arr.length > 0) {
                    resolve(result);
                    return;
                }
                // Fallback: transfer directly from Meta.Selection
                try {
                    const outStream = Gio.MemoryOutputStream.new_resizable();
                    await transferSelectionAsync(
                        this._selection,
                        Meta.SelectionType.SELECTION_CLIPBOARD,
                        mime,
                        outStream
                    );
                    outStream.close(null);
                    resolve(outStream.steal_as_bytes());
                } catch {
                    resolve(null);
                }
            };

            try {
                this._clipboard.get_content(St.ClipboardType.CLIPBOARD, mime, (_cb, bytes) => {
                    finish(bytes);
                });
            } catch {
                finish(null);
            }
        });
    }

    _recordText(text) {
        const bytes = GLib.Bytes.new(new TextEncoder().encode(text));
        const hash = this._sha256(bytes);

        if (this._consumeSuppressed(hash))
            return;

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
        this._scheduleSaveToDisk();
        this._notifyListeners();
    }

    async _recordImage(originalBytes, rawData, imgSpec) {
        let finalBytes = originalBytes;
        let finalMime = imgSpec.norm === 'image/x-png' ? 'image/png' : imgSpec.norm;
        let finalExt = imgSpec.ext;
        let width = 0;
        let height = 0;

        try {
            const stream = Gio.MemoryInputStream.new_from_bytes(originalBytes);
            const pixbuf = GdkPixbuf.Pixbuf.new_from_stream(stream, null);
            stream.close(null);
            if (!pixbuf)
                return false;

            width = pixbuf.get_width();
            height = pixbuf.get_height();

            // Normalize non-PNG images to PNG so pasting into Wayland/X11 apps works universally
            if (finalMime !== 'image/png') {
                try {
                    const [saved, pngBuf] = pixbuf.save_to_bufferv('png', [], []);
                    if (saved && pngBuf && pngBuf.length > 0) {
                        finalBytes = GLib.Bytes.new(pngBuf);
                        finalMime = 'image/png';
                        finalExt = 'png';
                    }
                } catch {
                    // Keep original bytes if PNG conversion is unsupported
                }
            }
        } catch {
            // Clipboard payload is not a valid image
            return false;
        }

        const hash = this._sha256(finalBytes);
        const rawHash = this._sha256(originalBytes);
        if (this._consumeSuppressed(hash) || this._consumeSuppressed(rawHash))
            return true;

        const existingIdx = this._entries.findIndex(
            e => e.type === EntryType.IMAGE && (e.hash === hash || e.hash === rawHash)
        );
        if (existingIdx !== -1) {
            const [existing] = this._entries.splice(existingIdx, 1);
            existing.timestamp = Date.now();
            this._entries.unshift(existing);
            this._trimHistory();
            this._scheduleSaveToDisk();
            this._notifyListeners();
            return true;
        }

        const id = `${Date.now()}-${Math.floor(Math.random() * 10000)}`;
        const imageFile = `img-${id}.${finalExt}`;
        const path = GLib.build_filenamev([this._imagesDir, imageFile]);

        try {
            const file = Gio.File.new_for_path(path);
            await replaceFileBytesAsync(file, finalBytes);

            this._entries.unshift({
                id,
                type: EntryType.IMAGE,
                imageFile,
                mimeType: finalMime,
                width,
                height,
                byteSize: finalBytes.get_size(),
                hash,
                pinned: false,
                timestamp: Date.now(),
            });

            this._trimHistory();
            this._scheduleSaveToDisk();
            this._notifyListeners();
            return true;
        } catch (e) {
            console.error(`GWClipb: failed to store clipboard image: ${e.message}`);
            return false;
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

    _scheduleSaveToDisk() {
        this._dirtySave = true;
        if (this._saveDebounceId)
            return;

        this._saveDebounceId = GLib.timeout_add_once(
            GLib.PRIORITY_DEFAULT,
            Timing.SAVE_DEBOUNCE_MS,
            () => {
                this._saveDebounceId = 0;
                this._saveToDiskAsync();
            }
        );
    }

    async _saveToDiskAsync() {
        if (!this._dirtySave)
            return;
        this._dirtySave = false;
        try {
            const file = Gio.File.new_for_path(this._historyPath);
            const bytes = GLib.Bytes.new(new TextEncoder().encode(JSON.stringify(this._entries)));
            await replaceFileBytesAsync(file, bytes);
        } catch (e) {
            console.error(`GWClipb: failed to save history: ${e.message}`);
        }
    }

    _flushSaveToDiskSync() {
        if (!this._dirtySave)
            return;
        this._dirtySave = false;
        try {
            const file = Gio.File.new_for_path(this._historyPath);
            const payload = new TextEncoder().encode(JSON.stringify(this._entries));
            file.replace_contents(payload, null, false, Gio.FileCreateFlags.PRIVATE, null);
        } catch (e) {
            console.error(`GWClipb: failed to flush history: ${e.message}`);
        }
    }

    destroy() {
        this._enabled = false;
        this._captureSeq++;

        for (const idAttr of ['_initialSyncId', '_captureDebounceId', '_saveDebounceId']) {
            if (this[idAttr]) {
                GLib.source_remove(this[idAttr]);
                this[idAttr] = 0;
            }
        }

        this._flushSaveToDiskSync();

        if (this._selection && this._selectionChangedId) {
            this._selection.disconnect(this._selectionChangedId);
            this._selectionChangedId = 0;
        }
        if (this._settings && this._captureEnabledId) {
            this._settings.disconnect(this._captureEnabledId);
            this._captureEnabledId = 0;
        }

        this._listeners.clear();
        this._suppressHashes.clear();
        this._selection = null;
        this._clipboard = null;
        this._settings = null;
    }
}
