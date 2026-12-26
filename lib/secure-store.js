'use strict';

// 登录凭据加密存储：用 Electron safeStorage 加密后原子写到 session.enc（权限 600）。
// 规则：
// - 加密不可用时绝不写明文（旧明文文件保留原样，不迁移、不删除）
// - 解密/解析失败时保护原文件（不删不改），由调用方提示用户重新扫码
// - 迁移旧 session.json：先原子写入并回读校验 session.enc，成功后才删除旧明文
const fs = require('node:fs');
const path = require('node:path');

const ENC_FILE = 'session.enc';
const LEGACY_FILE = 'session.json';
const ENC_VERSION = 1;
const ENC_ALG = 'electron-safeStorage';

function encPath(acctDir) {
  return path.join(acctDir, ENC_FILE);
}
function legacyPath(acctDir) {
  return path.join(acctDir, LEGACY_FILE);
}

function fileExists(p) {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

function isUsablePayload(payload) {
  return !!payload && typeof payload === 'object' && !Array.isArray(payload) && Array.isArray(payload.cookies);
}

// 同目录临时文件写入 + fsync + rename，最后 fsync 目录，保证不会出现半截文件
function atomicWriteFile(filePath, data, mode = 0o600) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(
    dir,
    '.' + path.basename(filePath) + '.tmp-' + process.pid + '-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8)
  );
  let fd = null;
  try {
    fd = fs.openSync(tmp, 'w', mode);
    fs.writeFileSync(fd, data);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    try {
      fs.chmodSync(tmp, mode);
    } catch {}
    fs.renameSync(tmp, filePath);
    try {
      const dfd = fs.openSync(dir, 'r');
      fs.fsyncSync(dfd);
      fs.closeSync(dfd);
    } catch {}
  } catch (e) {
    try {
      if (fd != null) fs.closeSync(fd);
    } catch {}
    try {
      fs.unlinkSync(tmp);
    } catch {}
    throw e;
  }
}

function createSessionStore({ safeStorage, log = () => {}, nowIso = () => new Date().toISOString() } = {}) {
  function encryptionAvailable() {
    if (!safeStorage) return false;
    try {
      if (typeof safeStorage.isEncryptionAvailable !== 'function') return false;
      if (!safeStorage.isEncryptionAvailable()) return false;
      // Linux 的 basic_text 本质仍是明文，视为不可用
      if (typeof safeStorage.getSelectedStorageBackend === 'function') {
        let backend = '';
        try {
          backend = String(safeStorage.getSelectedStorageBackend() || '');
        } catch {}
        if (backend === 'basic_text') return false;
      }
      return true;
    } catch {
      return false;
    }
  }

  function encode(payload) {
    if (!isUsablePayload(payload)) return { ok: false, reason: 'invalid_payload' };
    if (!encryptionAvailable()) return { ok: false, reason: 'encryption_unavailable' };
    try {
      const plain = JSON.stringify(payload);
      const buf = safeStorage.encryptString(plain);
      if (!buf || !buf.length) return { ok: false, reason: 'encrypt_failed' };
      const wrapped = JSON.stringify({
        v: ENC_VERSION,
        alg: ENC_ALG,
        savedAt: String(payload.savedAt || nowIso()),
        data: Buffer.from(buf).toString('base64'),
      });
      return { ok: true, text: wrapped + '\n' };
    } catch {
      return { ok: false, reason: 'encrypt_failed' };
    }
  }

  function decodeText(raw) {
    if (!encryptionAvailable()) return { ok: false, reason: 'encryption_unavailable' };
    let wrapper = null;
    try {
      wrapper = JSON.parse(String(raw));
    } catch {
      return { ok: false, reason: 'corrupt' };
    }
    if (!wrapper || typeof wrapper !== 'object') return { ok: false, reason: 'corrupt' };
    if (wrapper.v !== ENC_VERSION || wrapper.alg !== ENC_ALG) return { ok: false, reason: 'unsupported' };
    if (typeof wrapper.data !== 'string' || !wrapper.data) return { ok: false, reason: 'corrupt' };
    let plain = '';
    try {
      plain = safeStorage.decryptString(Buffer.from(wrapper.data, 'base64'));
    } catch {
      return { ok: false, reason: 'decrypt_failed' };
    }
    let payload = null;
    try {
      payload = JSON.parse(plain);
    } catch {
      return { ok: false, reason: 'corrupt' };
    }
    if (!isUsablePayload(payload)) return { ok: false, reason: 'corrupt' };
    return { ok: true, payload };
  }

  function readLegacy(acctDir) {
    try {
      const raw = JSON.parse(fs.readFileSync(legacyPath(acctDir), 'utf8'));
      if (!isUsablePayload(raw)) return { ok: false, reason: 'legacy_corrupt' };
      return { ok: true, payload: raw };
    } catch {
      return { ok: false, reason: 'legacy_corrupt' };
    }
  }

  function backupCorruptEnc(acctDir) {
    const src = encPath(acctDir);
    if (!fileExists(src)) return '';
    const dst = path.join(path.dirname(src), `${ENC_FILE}.bak-${Date.now()}`);
    try {
      fs.copyFileSync(src, dst);
      try {
        fs.chmodSync(dst, 0o600);
      } catch {}
      log(`session.enc unreadable → backup kept as ${path.basename(dst)}`);
      return dst;
    } catch {
      return '';
    }
  }

  // 加密保存：原子写入并回读校验；旧明文仅在加密文件写入成功后删除
  function save(acctDir, payload) {
    const dir = String(acctDir || '');
    if (!dir) return { ok: false, reason: 'bad_dir' };
    if (!isUsablePayload(payload)) return { ok: false, reason: 'invalid_payload' };
    if (!encryptionAvailable()) return { ok: false, reason: 'encryption_unavailable' };
    const enc = encode(payload);
    if (!enc.ok) return enc;
    // 写入前先在内存里回读校验，防止把解不开的内容写到磁盘
    const check = decodeText(enc.text);
    if (!check.ok) return { ok: false, reason: 'verify_failed' };

    const encFile = encPath(dir);
    let backedUp = false;
    if (fileExists(encFile)) {
      let existing = '';
      try {
        existing = fs.readFileSync(encFile, 'utf8');
      } catch {}
      const old = decodeText(existing);
      if (!old.ok) {
        if (backupCorruptEnc(dir)) backedUp = true;
      }
    }
    try {
      atomicWriteFile(encFile, enc.text, 0o600);
    } catch {
      return { ok: false, reason: 'write_failed' };
    }
    // 回读磁盘校验
    let written = '';
    try {
      written = fs.readFileSync(encFile, 'utf8');
    } catch {
      return { ok: false, reason: 'write_failed' };
    }
    const verify = decodeText(written);
    if (!verify.ok) return { ok: false, reason: 'verify_failed' };
    if (fileExists(legacyPath(dir))) {
      try {
        fs.unlinkSync(legacyPath(dir));
        log('legacy session.json removed after encrypted save');
      } catch {}
    }
    return { ok: true, backedUp };
  }

  function load(acctDir) {
    const dir = String(acctDir || '');
    if (!dir) return { ok: false, reason: 'missing' };
    const encFile = encPath(dir);
    if (fileExists(encFile)) {
      if (!encryptionAvailable()) return { ok: false, reason: 'encryption_unavailable', protected: true };
      let raw = '';
      try {
        raw = fs.readFileSync(encFile, 'utf8');
      } catch {
        return { ok: false, reason: 'corrupt', protected: true };
      }
      const dec = decodeText(raw);
      if (!dec.ok) {
        // 解密失败：原文件不删不改
        return { ok: false, reason: dec.reason, protected: true };
      }
      return { ok: true, payload: dec.payload, encrypted: true, legacy: false };
    }
    if (fileExists(legacyPath(dir))) {
      const leg = readLegacy(dir);
      if (!leg.ok) return { ok: false, reason: 'legacy_corrupt', protected: true };
      return { ok: true, payload: leg.payload, encrypted: false, legacy: true };
    }
    return { ok: false, reason: 'missing' };
  }

  // 迁移旧明文 session.json 到加密 session.enc（原子、可回读校验）；失败时保留旧文件
  function migrateLegacy(acctDir) {
    const dir = String(acctDir || '');
    if (!dir) return { ok: true, migrated: false };
    if (!fileExists(legacyPath(dir))) return { ok: true, migrated: false };
    if (!encryptionAvailable()) {
      return { ok: false, reason: 'encryption_unavailable', migrated: false, keptLegacy: true };
    }
    const leg = readLegacy(dir);
    if (!leg.ok) return { ok: false, reason: 'legacy_corrupt', migrated: false, keptLegacy: true };

    const encFile = encPath(dir);
    if (fileExists(encFile)) {
      let existing = '';
      try {
        existing = fs.readFileSync(encFile, 'utf8');
      } catch {}
      const old = decodeText(existing);
      if (old.ok) {
        // 已有可用加密文件：只清理旧明文残留，不覆盖加密文件
        try {
          fs.unlinkSync(legacyPath(dir));
        } catch {}
        return { ok: true, migrated: false, cleanedLegacy: true };
      }
      // 已有文件解不开：先备份原文件再写入
      backupCorruptEnc(dir);
    }

    const enc = encode(leg.payload);
    if (!enc.ok) return { ok: false, reason: enc.reason, migrated: false, keptLegacy: true };
    const preCheck = decodeText(enc.text);
    if (!preCheck.ok) return { ok: false, reason: 'verify_failed', migrated: false, keptLegacy: true };
    try {
      atomicWriteFile(encFile, enc.text, 0o600);
    } catch {
      return { ok: false, reason: 'write_failed', migrated: false, keptLegacy: true };
    }
    let written = '';
    try {
      written = fs.readFileSync(encFile, 'utf8');
    } catch {
      return { ok: false, reason: 'write_failed', migrated: false, keptLegacy: true };
    }
    const verify = decodeText(written);
    if (!verify.ok) return { ok: false, reason: 'verify_failed', migrated: false, keptLegacy: true };
    try {
      fs.unlinkSync(legacyPath(dir));
    } catch {
      // 旧明文删除失败也保留，不破坏加密文件
      return { ok: true, migrated: true, legacyKept: true };
    }
    return { ok: true, migrated: true };
  }

  // 仅在用户主动退出/服务端确认失效时调用；解密失败路径绝不能调用
  function remove(acctDir) {
    const dir = String(acctDir || '');
    const removed = [];
    for (const p of [encPath(dir), legacyPath(dir)]) {
      try {
        if (fs.statSync(p).isFile()) {
          fs.unlinkSync(p);
          removed.push(path.basename(p));
        }
      } catch {}
    }
    return removed;
  }

  function hasEncrypted(acctDir) {
    return fileExists(encPath(acctDir));
  }

  function hasLegacy(acctDir) {
    return fileExists(legacyPath(acctDir));
  }

  return { encryptionAvailable, save, load, migrateLegacy, remove, hasEncrypted, hasLegacy };
}

module.exports = {
  ENC_FILE,
  LEGACY_FILE,
  atomicWriteFile,
  createSessionStore,
};
