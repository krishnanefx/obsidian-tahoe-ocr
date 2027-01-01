/*
 * Tahoe OCR's own layer over the shared reader (ocr.js, kept identical to
 * Tahoe Organize's): the rules for which images get read in the background
 * (folders, sizes, changed images) and the helpers the commands use.
 */

import { Modal, Setting } from "obsidian";
import { OcrIndex } from "./ocr";
import { isImage } from "./util";

const MAX_READ_MB = 40; // the shared reader never reads anything larger

function folderList(text) {
  return String(text || "")
    .split("\n")
    .map((l) => l.trim().replace(/\\/g, "/").replace(/^(?:\.\/)+/, "").replace(/^\/+|\/+$/g, ""))
    .filter(Boolean);
}

class ReaderIndex extends OcrIndex {
  // A file the background reading leaves alone, or null if it may be read.
  skipReason(file) {
    const s = this.plugin.settings;
    if (folderList(s.ocrExcludeFolders).some((f) => file.path.startsWith(`${f}/`))) return "folder";
    if (s.ocrMinKb > 0 && file.stat.size < s.ocrMinKb * 1024) return "small";
    if (file.stat.size > Math.min(s.ocrMaxMb || MAX_READ_MB, MAX_READ_MB) * 1e6) return "large";
    if (!s.ocrRereadChanged && !this.forcing && this.entries[file.path]) return "unchanged";
    return null;
  }

  enqueue(file) {
    if (!this.explicit && this.skipReason(file)) return;
    super.enqueue(file);
  }

  scanAll(force = false) {
    this.forcing = force;
    try {
      return super.scanAll(force);
    } finally {
      this.forcing = false;
    }
  }

  // A read the user asked for: only the 40 MB limit still applies.
  readNow(file) {
    if (!isImage(file) || file.stat.size > MAX_READ_MB * 1e6) return false;
    this.explicit = true;
    try {
      super.enqueue(file);
    } finally {
      this.explicit = false;
    }
    return true;
  }

  clear() {
    this.entries = {};
    this.queue = [];
    return this.save();
  }
}

// In an HTML attribute, &amp; stands for &: <img src="Q&amp;A.png"> is the file Q&A.png.
function htmlText(text) {
  const named = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
  return text.replace(/&(?:#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6})|(amp|lt|gt|quot|apos));/g, (all, dec, hex, name) => {
    if (name) return named[name];
    const code = dec ? parseInt(dec, 10) : parseInt(hex, 16);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : all;
  });
}

// The images a line of Markdown embeds, nearest to the cursor first.
function embedsOnLine(line, ch) {
  const found = [];
  const re = /!?\[\[([^\]|#\\]+)\\?(?:[|#][^\]]*)?\]\]|!\[(?:[^[\]]|\[[^\]]*\])*\]\(((?:[^()]|\([^()]*\))+)\)|<img\b[^>]*?[\s"']src\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s"'>]+))|<img\b(?![^>]*[\s"']src\s*=\s*["']?[^\s"'>])[^>]*?\s(?:srcset|data-srcset|data-lazy-srcset|data-src|data-lazy-src|data-lazy|data-lazyload|data-echo|data-original)\s*=\s*["']\s*([^\s"',]+)/gi; // the path may hold one level of parentheses: Screenshot%20(1).png
  let m;
  while ((m = re.exec(line))) {
    let target = m[1] || m[2] || m[3] || m[4] || (m[5] || "").replace(/\/$/, "") || m[6] || ""; // [[wikilink]], ![](markdown), <img src="html"> or an <img> with only a srcset or a lazy-loading data-src, data-lazy-src, data-lazy, data-echo or data-original, even after an empty src (its first image)
    try {
      // ![alt](path "title") and ![alt](<path with spaces> 'title'): the title isn't part of the path.
      if (m[3] || m[4] || m[5] || m[6]) target = htmlText(target);
      target = target.trim().replace(/^(.*?)\s+(?:"[^"]*"|'[^']*')$/, "$1");
      target = target.replace(/^<|>$/g, "");
      if (m[2]) target = target.replace(/\\([!-/:-@[-`{-~])/g, "$1"); // ![](a\(1\).png): a backslash escapes the punctuation after it
      if (!m[1]) target = target.replace(/\s+=\d*x?\d*$/, "").replace(/#.*$/, ""); // ![](a.png =200x100) and ![](a.png#center): a size or a heading isn't part of the path
      target = decodeURIComponent(target); // %20, %23 (#), %26 (&), %3F (?), %2B (+), %2C (,) and the rest: all back to the real characters
    } catch {
      // a name with a bare % (50% off.png) can't be decoded: keep it as typed, without the <>
    }
    found.push({ target, distance: ch >= m.index && ch <= m.index + m[0].length ? 0 : Math.min(Math.abs(ch - m.index), Math.abs(ch - (m.index + m[0].length))) });
  }
  return found.sort((a, b) => a.distance - b.distance).map((f) => f.target);
}

// The image files a note embeds.
function imagesInNote(app, note) {
  const out = [];
  for (const dest of Object.keys((app.metadataCache.resolvedLinks || {})[note.path] || {})) {
    const f = app.vault.getAbstractFileByPath(dest);
    if (isImage(f)) out.push(f);
  }
  return out;
}

class ConfirmModal extends Modal {
  constructor(app, title, text, action, onConfirm) {
    super(app);
    this.title = title;
    this.text = text;
    this.action = action;
    this.onConfirm = onConfirm;
  }

  onOpen() {
    this.setTitle(this.title);
    this.contentEl.createEl("p", { text: this.text });
    new Setting(this.contentEl)
      .addButton((b) => b.setButtonText("Cancel").onClick(() => this.close()))
      .addButton((b) =>
        b
          .setButtonText(this.action)
          .setWarning()
          .onClick(() => {
            this.close();
            this.onConfirm();
          })
      );
  }

  onClose() {
    this.contentEl.empty();
  }
}

export { ReaderIndex, ConfirmModal, folderList, embedsOnLine, imagesInNote };
