import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ml_kem1024 } from '@noble/post-quantum/ml-kem.js';
import { ml_dsa87 } from '@noble/post-quantum/ml-dsa.js';

export type BackupAeadCipher = 'AES-256-GCM' | 'ChaCha20-Poly1305';

interface StoredPqcKeyVault {
  schemaVersion: 1;
  createdAt: string;
  mlKem1024PublicKeyB64: string;
  mlKem1024SecretKeyB64: string;
  x25519PublicKeyDerB64: string;
  x25519PrivateKeyDerB64: string;
  mlDsa87PublicKeyB64: string;
  mlDsa87SecretKeyB64: string;
}

export interface PqcPublicStatus {
  enabled: boolean;
  kemAlgorithm: 'ML-KEM-1024 (NIST FIPS 203) + X25519 (RFC 7748)';
  kdfAlgorithm: 'HKDF-SHA-512 + scrypt (N=32768, r=8, p=1)';
  signatureAlgorithm: 'ML-DSA-87 (NIST FIPS 204)';
  supportedCiphers: BackupAeadCipher[];
  mlKem1024Fingerprint: string;
  x25519Fingerprint: string;
  mlDsa87Fingerprint: string;
  vaultCreatedAt: string;
}

export interface PqcEncryptedBackupEnvelope {
  format: 'stratafi-pqc-backup-v1';
  createdAt: string;
  controllerVersion: string;
  iteration: number;
  cipher: BackupAeadCipher;
  kem: 'ML-KEM-1024+X25519-HKDF-SHA512';
  signatureAlg: 'ML-DSA-87';
  aad: string;
  ivB64: string;
  authTagB64: string;
  ciphertextB64: string;
  hybridPqcSlot: {
    keyFingerprint: string;
    mlKem1024CipherTextB64: string;
    ephemeralX25519PubDerB64: string;
    hkdfSaltB64: string;
    wrappedCekIvB64: string;
    wrappedCekTagB64: string;
    wrappedCekB64: string;
  };
  passphraseSlot?: {
    kdf: 'scrypt';
    N: number;
    r: number;
    p: number;
    saltB64: string;
    wrappedCekIvB64: string;
    wrappedCekTagB64: string;
    wrappedCekB64: string;
  };
  signer: {
    algorithm: 'ML-DSA-87';
    publicKeyFingerprint: string;
    publicKeyB64: string;
  };
  signatureB64: string;
}

const SCRYPT_PARAMS = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 } as const;

function sha256Fingerprint(buf: Uint8Array | Buffer): string {
  return crypto
    .createHash('sha256')
    .update(buf)
    .digest('hex')
    .slice(0, 32)
    .match(/.{1,4}/g)!
    .join(':');
}

function aeadEncrypt(
  cipherSuite: BackupAeadCipher,
  key32: Buffer,
  plaintext: Buffer,
  aad: Buffer
): { iv: Buffer; ciphertext: Buffer; authTag: Buffer } {
  const iv = crypto.randomBytes(12);
  if (cipherSuite === 'ChaCha20-Poly1305') {
    const cipher = crypto.createCipheriv('chacha20-poly1305', key32, iv, {
      authTagLength: 16,
    });
    cipher.setAAD(aad, { plaintextLength: plaintext.length });
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const authTag = cipher.getAuthTag();
    return { iv, ciphertext, authTag };
  }

  const cipher = crypto.createCipheriv('aes-256-gcm', key32, iv, {
    authTagLength: 16,
  });
  cipher.setAAD(aad);
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return { iv, ciphertext, authTag };
}

function aeadDecrypt(
  cipherSuite: BackupAeadCipher,
  key32: Buffer,
  iv: Buffer,
  ciphertext: Buffer,
  authTag: Buffer,
  aad: Buffer
): Buffer {
  if (cipherSuite === 'ChaCha20-Poly1305') {
    const decipher = crypto.createDecipheriv('chacha20-poly1305', key32, iv, {
      authTagLength: 16,
    });
    decipher.setAAD(aad, { plaintextLength: ciphertext.length });
    decipher.setAuthTag(authTag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  }

  const decipher = crypto.createDecipheriv('aes-256-gcm', key32, iv, {
    authTagLength: 16,
  });
  decipher.setAAD(aad);
  decipher.setAuthTag(authTag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

function canonicalEnvelopePayload(
  env: Omit<PqcEncryptedBackupEnvelope, 'signatureB64'>
): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(env));
}

export function hashPasswordScryptHardened(password: string): {
  algorithm: 'scrypt-v2';
  N: number;
  r: number;
  p: number;
  salt: string;
  passwordHash: string;
} {
  const salt = crypto.randomBytes(32).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64, SCRYPT_PARAMS);
  return {
    algorithm: 'scrypt-v2',
    N: SCRYPT_PARAMS.N,
    r: SCRYPT_PARAMS.r,
    p: SCRYPT_PARAMS.p,
    salt,
    passwordHash: derived.toString('hex'),
  };
}

export function verifyPasswordScrypt(params: {
  password: string;
  salt: string;
  passwordHashHex: string;
  N?: number;
  r?: number;
  p?: number;
}): boolean {
  const expected = Buffer.from(params.passwordHashHex, 'hex');
  const opts =
    params.N && params.r && params.p
      ? { N: params.N, r: params.r, p: params.p, maxmem: 128 * 1024 * 1024 }
      : undefined;
  const derived = opts
    ? crypto.scryptSync(params.password, params.salt, expected.length, opts)
    : crypto.scryptSync(params.password, params.salt, expected.length);
  return derived.length === expected.length && crypto.timingSafeEqual(derived, expected);
}

/**
 * Manages the controller's Hybrid Post-Quantum Identity (ML-KEM-1024 + X25519 + ML-DSA-87),
 * PQ-signed login session tokens, and hybrid encrypted & signed backup envelopes.
 */
export class StrataFiPqcVault {
  private readonly dataDir: string;
  private readonly vaultFile: string;
  private vault: StoredPqcKeyVault | null = null;
  private readonly revokedTokenIds = new Set<string>();

  constructor(dataDir: string) {
    this.dataDir = path.resolve(dataDir);
    this.vaultFile = path.resolve(this.dataDir, 'stratafi-pqc-keys.json');
    if (!this.vaultFile.startsWith(this.dataDir + path.sep)) {
      throw new Error('Ungültiger Pfad für PQC-Schlüsseltresor.');
    }
  }

  private loadOrCreateVault(): StoredPqcKeyVault {
    if (this.vault) return this.vault;

    if (fs.existsSync(this.vaultFile)) {
      try {
        const parsed = JSON.parse(
          fs.readFileSync(this.vaultFile, 'utf-8')
        ) as Partial<StoredPqcKeyVault>;
        if (
          parsed.mlKem1024PublicKeyB64 &&
          parsed.mlKem1024SecretKeyB64 &&
          parsed.x25519PublicKeyDerB64 &&
          parsed.x25519PrivateKeyDerB64 &&
          parsed.mlDsa87PublicKeyB64 &&
          parsed.mlDsa87SecretKeyB64
        ) {
          this.vault = parsed as StoredPqcKeyVault;
          return this.vault;
        }
      } catch {
        // Regenerate vault if corrupted
      }
    }

    if (!fs.existsSync(this.dataDir)) {
      fs.mkdirSync(this.dataDir, { recursive: true });
    }

    const kem = ml_kem1024.keygen();
    const dsa = ml_dsa87.keygen();
    const x25519 = crypto.generateKeyPairSync('x25519');
    const xPubDer = x25519.publicKey.export({ format: 'der', type: 'spki' });
    const xPrivDer = x25519.privateKey.export({ format: 'der', type: 'pkcs8' });

    const created: StoredPqcKeyVault = {
      schemaVersion: 1,
      createdAt: new Date().toISOString(),
      mlKem1024PublicKeyB64: Buffer.from(kem.publicKey).toString('base64'),
      mlKem1024SecretKeyB64: Buffer.from(kem.secretKey).toString('base64'),
      x25519PublicKeyDerB64: Buffer.from(xPubDer).toString('base64'),
      x25519PrivateKeyDerB64: Buffer.from(xPrivDer).toString('base64'),
      mlDsa87PublicKeyB64: Buffer.from(dsa.publicKey).toString('base64'),
      mlDsa87SecretKeyB64: Buffer.from(dsa.secretKey).toString('base64'),
    };

    const tmp = path.resolve(this.dataDir, `stratafi-pqc.${Date.now()}.tmp`);
    if (!tmp.startsWith(this.dataDir + path.sep)) {
      throw new Error('Ungültiger temporärer Tresorpfad.');
    }
    fs.writeFileSync(tmp, JSON.stringify(created, null, 2), {
      encoding: 'utf-8',
      mode: 0o600,
    });
    fs.renameSync(tmp, this.vaultFile);
    this.vault = created;
    return created;
  }

  public getPublicStatus(): PqcPublicStatus {
    const v = this.loadOrCreateVault();
    return {
      enabled: true,
      kemAlgorithm: 'ML-KEM-1024 (NIST FIPS 203) + X25519 (RFC 7748)',
      kdfAlgorithm: 'HKDF-SHA-512 + scrypt (N=32768, r=8, p=1)',
      signatureAlgorithm: 'ML-DSA-87 (NIST FIPS 204)',
      supportedCiphers: ['AES-256-GCM', 'ChaCha20-Poly1305'],
      mlKem1024Fingerprint: sha256Fingerprint(Buffer.from(v.mlKem1024PublicKeyB64, 'base64')),
      x25519Fingerprint: sha256Fingerprint(Buffer.from(v.x25519PublicKeyDerB64, 'base64')),
      mlDsa87Fingerprint: sha256Fingerprint(Buffer.from(v.mlDsa87PublicKeyB64, 'base64')),
      vaultCreatedAt: v.createdAt,
    };
  }

  /**
   * Issues a Post-Quantum ML-DSA-87 (FIPS 204) signed session token for local admin login.
   */
  public issuePqSessionToken(
    username: string,
    ttlSeconds = 86400
  ): { token: string; expiresAt: number; algorithm: 'ML-DSA-87'; jti: string } {
    const v = this.loadOrCreateVault();
    const dsaSecret = new Uint8Array(Buffer.from(v.mlDsa87SecretKeyB64, 'base64'));
    const dsaFp = sha256Fingerprint(Buffer.from(v.mlDsa87PublicKeyB64, 'base64'));
    const nowSec = Math.floor(Date.now() / 1000);
    const expSec = nowSec + ttlSeconds;
    const jti = crypto.randomBytes(16).toString('hex');

    const payload = {
      alg: 'ML-DSA-87',
      sub: username,
      jti,
      iat: nowSec,
      exp: expSec,
      fp: dsaFp,
    };

    const payloadB64Url = Buffer.from(JSON.stringify(payload), 'utf-8').toString('base64url');
    const msgBytes = new TextEncoder().encode(`stratafi-pqc1.${payloadB64Url}`);
    const sig = ml_dsa87.sign(msgBytes, dsaSecret);
    const sigB64Url = Buffer.from(sig).toString('base64url');

    return {
      token: `stratafi-pqc1.${payloadB64Url}.${sigB64Url}`,
      expiresAt: expSec * 1000,
      algorithm: 'ML-DSA-87',
      jti,
    };
  }

  public verifyPqSessionToken(token: string): {
    valid: boolean;
    username?: string;
    jti?: string;
    expiresAt?: number;
  } {
    if (!token || !token.startsWith('stratafi-pqc1.')) {
      return { valid: false };
    }
    const parts = token.split('.');
    if (parts.length !== 3) return { valid: false };
    const [, payloadB64Url, sigB64Url] = parts;

    try {
      const v = this.loadOrCreateVault();
      const dsaPub = new Uint8Array(Buffer.from(v.mlDsa87PublicKeyB64, 'base64'));
      const msgBytes = new TextEncoder().encode(`stratafi-pqc1.${payloadB64Url}`);
      const sigBytes = new Uint8Array(Buffer.from(sigB64Url, 'base64url'));

      if (!ml_dsa87.verify(sigBytes, msgBytes, dsaPub)) {
        return { valid: false };
      }

      const payload = JSON.parse(
        Buffer.from(payloadB64Url, 'base64url').toString('utf-8')
      ) as { sub?: string; jti?: string; exp?: number };

      if (
        !payload.sub ||
        !payload.jti ||
        typeof payload.exp !== 'number' ||
        payload.exp * 1000 <= Date.now() ||
        this.revokedTokenIds.has(payload.jti)
      ) {
        return { valid: false };
      }

      return {
        valid: true,
        username: payload.sub,
        jti: payload.jti,
        expiresAt: payload.exp * 1000,
      };
    } catch {
      return { valid: false };
    }
  }

  public revokePqSessionToken(token: string): void {
    const verified = this.verifyPqSessionToken(token);
    if (verified.valid && verified.jti) {
      this.revokedTokenIds.add(verified.jti);
    }
  }

  /**
   * Encrypts a backup payload using Hybrid ML-KEM-1024 + X25519 + HKDF-SHA-512
   * with AES-256-GCM or ChaCha20-Poly1305 (plus optional scrypt passphrase slot)
   * and signs the entire envelope with ML-DSA-87 (NIST FIPS 204).
   */
  public encryptBackup(params: {
    plaintext: string;
    cipher?: BackupAeadCipher;
    passphrase?: string;
    controllerVersion: string;
    iteration: number;
  }): PqcEncryptedBackupEnvelope {
    const v = this.loadOrCreateVault();
    const cipherSuite: BackupAeadCipher =
      params.cipher === 'ChaCha20-Poly1305' ? 'ChaCha20-Poly1305' : 'AES-256-GCM';

    const cek = crypto.randomBytes(32);
    const aadStr = `stratafi-pqc-backup-v1|${params.controllerVersion}|${cipherSuite}|ML-KEM-1024+X25519`;
    const aadBuf = Buffer.from(aadStr, 'utf-8');

    const encryptedBody = aeadEncrypt(
      cipherSuite,
      cek,
      Buffer.from(params.plaintext, 'utf-8'),
      aadBuf
    );

    // Hybrid PQC Recipient Slot: ML-KEM-1024 + ephemeral X25519 -> HKDF-SHA-512 -> Wrap CEK
    const mlKemPub = new Uint8Array(Buffer.from(v.mlKem1024PublicKeyB64, 'base64'));
    const kemEncap = ml_kem1024.encapsulate(mlKemPub);

    const recipientXPub = crypto.createPublicKey({
      key: Buffer.from(v.x25519PublicKeyDerB64, 'base64'),
      format: 'der',
      type: 'spki',
    });
    const ephX = crypto.generateKeyPairSync('x25519');
    const ssX25519 = crypto.diffieHellman({
      privateKey: ephX.privateKey,
      publicKey: recipientXPub,
    });

    const hkdfSalt = crypto.randomBytes(32);
    const hybridIkm = Buffer.concat([Buffer.from(kemEncap.sharedSecret), ssX25519]);
    const hybridKek = Buffer.from(
      crypto.hkdfSync(
        'sha512',
        hybridIkm,
        hkdfSalt,
        Buffer.from('stratafi-pqc-backup-kek-v1', 'utf-8'),
        32
      )
    );
    const wrappedHybrid = aeadEncrypt(
      cipherSuite,
      hybridKek,
      cek,
      Buffer.from('stratafi-cek-hybrid-slot', 'utf-8')
    );

    // Optional portable scrypt passphrase slot for cross-host disaster recovery
    let passphraseSlot: PqcEncryptedBackupEnvelope['passphraseSlot'];
    if (typeof params.passphrase === 'string' && params.passphrase.length >= 8) {
      const salt = crypto.randomBytes(32);
      const passKek = crypto.scryptSync(params.passphrase, salt, 32, SCRYPT_PARAMS);
      const wrappedPass = aeadEncrypt(
        cipherSuite,
        passKek,
        cek,
        Buffer.from('stratafi-cek-passphrase-slot', 'utf-8')
      );
      passphraseSlot = {
        kdf: 'scrypt',
        N: SCRYPT_PARAMS.N,
        r: SCRYPT_PARAMS.r,
        p: SCRYPT_PARAMS.p,
        saltB64: salt.toString('base64'),
        wrappedCekIvB64: wrappedPass.iv.toString('base64'),
        wrappedCekTagB64: wrappedPass.authTag.toString('base64'),
        wrappedCekB64: wrappedPass.ciphertext.toString('base64'),
      };
    }

    const dsaPubBytes = Buffer.from(v.mlDsa87PublicKeyB64, 'base64');
    const unsignedEnvelope: Omit<PqcEncryptedBackupEnvelope, 'signatureB64'> = {
      format: 'stratafi-pqc-backup-v1',
      createdAt: new Date().toISOString(),
      controllerVersion: params.controllerVersion,
      iteration: params.iteration,
      cipher: cipherSuite,
      kem: 'ML-KEM-1024+X25519-HKDF-SHA512',
      signatureAlg: 'ML-DSA-87',
      aad: aadStr,
      ivB64: encryptedBody.iv.toString('base64'),
      authTagB64: encryptedBody.authTag.toString('base64'),
      ciphertextB64: encryptedBody.ciphertext.toString('base64'),
      hybridPqcSlot: {
        keyFingerprint: sha256Fingerprint(mlKemPub),
        mlKem1024CipherTextB64: Buffer.from(kemEncap.cipherText).toString('base64'),
        ephemeralX25519PubDerB64: Buffer.from(
          ephX.publicKey.export({ format: 'der', type: 'spki' })
        ).toString('base64'),
        hkdfSaltB64: hkdfSalt.toString('base64'),
        wrappedCekIvB64: wrappedHybrid.iv.toString('base64'),
        wrappedCekTagB64: wrappedHybrid.authTag.toString('base64'),
        wrappedCekB64: wrappedHybrid.ciphertext.toString('base64'),
      },
      ...(passphraseSlot ? { passphraseSlot } : {}),
      signer: {
        algorithm: 'ML-DSA-87',
        publicKeyFingerprint: sha256Fingerprint(dsaPubBytes),
        publicKeyB64: v.mlDsa87PublicKeyB64,
      },
    };

    const dsaSecret = new Uint8Array(Buffer.from(v.mlDsa87SecretKeyB64, 'base64'));
    const sig = ml_dsa87.sign(canonicalEnvelopePayload(unsignedEnvelope), dsaSecret);

    return {
      ...unsignedEnvelope,
      signatureB64: Buffer.from(sig).toString('base64'),
    };
  }

  /**
   * Verifies the ML-DSA-87 post-quantum signature and decrypts a Hybrid PQC backup envelope
   * using either this controller's ML-KEM-1024+X25519 keys or the scrypt recovery passphrase.
   */
  public decryptBackup(
    envelope: PqcEncryptedBackupEnvelope,
    passphrase?: string
  ): {
    plaintext: string;
    verifiedSignature: boolean;
    decryptedVia: 'hybrid-pqc' | 'scrypt-passphrase';
  } {
    if (!envelope || envelope.format !== 'stratafi-pqc-backup-v1') {
      throw new Error('Ungültiges PQC-Backup-Format.');
    }

    const { signatureB64, ...unsigned } = envelope;
    if (!signatureB64 || !envelope.signer?.publicKeyB64) {
      throw new Error('ML-DSA-87 Post-Quantum-Signatur fehlt im Backup.');
    }

    const signerPub = new Uint8Array(Buffer.from(envelope.signer.publicKeyB64, 'base64'));
    const sigBytes = new Uint8Array(Buffer.from(signatureB64, 'base64'));
    const sigValid = ml_dsa87.verify(sigBytes, canonicalEnvelopePayload(unsigned), signerPub);
    if (!sigValid) {
      throw new Error('ML-DSA-87 Signaturprüfung fehlgeschlagen — Backup wurde manipuliert.');
    }

    const v = this.loadOrCreateVault();
    const cipherSuite: BackupAeadCipher =
      envelope.cipher === 'ChaCha20-Poly1305' ? 'ChaCha20-Poly1305' : 'AES-256-GCM';

    let cek: Buffer | null = null;
    let decryptedVia: 'hybrid-pqc' | 'scrypt-passphrase' = 'hybrid-pqc';

    // 1. Try Hybrid ML-KEM-1024 + X25519 decapsulation with this controller's identity keys
    try {
      const mlKemSecret = new Uint8Array(Buffer.from(v.mlKem1024SecretKeyB64, 'base64'));
      const kemCt = new Uint8Array(
        Buffer.from(envelope.hybridPqcSlot.mlKem1024CipherTextB64, 'base64')
      );
      const ssMlKem = ml_kem1024.decapsulate(kemCt, mlKemSecret);

      const xPriv = crypto.createPrivateKey({
        key: Buffer.from(v.x25519PrivateKeyDerB64, 'base64'),
        format: 'der',
        type: 'pkcs8',
      });
      const ephXPub = crypto.createPublicKey({
        key: Buffer.from(envelope.hybridPqcSlot.ephemeralX25519PubDerB64, 'base64'),
        format: 'der',
        type: 'spki',
      });
      const ssX25519 = crypto.diffieHellman({ privateKey: xPriv, publicKey: ephXPub });

      const hkdfSalt = Buffer.from(envelope.hybridPqcSlot.hkdfSaltB64, 'base64');
      const hybridIkm = Buffer.concat([Buffer.from(ssMlKem), ssX25519]);
      const hybridKek = Buffer.from(
        crypto.hkdfSync(
          'sha512',
          hybridIkm,
          hkdfSalt,
          Buffer.from('stratafi-pqc-backup-kek-v1', 'utf-8'),
          32
        )
      );

      cek = aeadDecrypt(
        cipherSuite,
        hybridKek,
        Buffer.from(envelope.hybridPqcSlot.wrappedCekIvB64, 'base64'),
        Buffer.from(envelope.hybridPqcSlot.wrappedCekB64, 'base64'),
        Buffer.from(envelope.hybridPqcSlot.wrappedCekTagB64, 'base64'),
        Buffer.from('stratafi-cek-hybrid-slot', 'utf-8')
      );
      decryptedVia = 'hybrid-pqc';
    } catch {
      cek = null;
    }

    // 2. Fallback to portable scrypt recovery passphrase slot (e.g. restore on a new server)
    if (!cek && envelope.passphraseSlot) {
      if (!passphrase || passphrase.length < 8) {
        throw new Error(
          'Backup stammt von einem anderen Controller-Schlüssel — bitte Recovery-Passphrase angeben.'
        );
      }
      const slot = envelope.passphraseSlot;
      const passKek = crypto.scryptSync(
        passphrase,
        Buffer.from(slot.saltB64, 'base64'),
        32,
        { N: slot.N, r: slot.r, p: slot.p, maxmem: 128 * 1024 * 1024 }
      );
      try {
        cek = aeadDecrypt(
          cipherSuite,
          passKek,
          Buffer.from(slot.wrappedCekIvB64, 'base64'),
          Buffer.from(slot.wrappedCekB64, 'base64'),
          Buffer.from(slot.wrappedCekTagB64, 'base64'),
          Buffer.from('stratafi-cek-passphrase-slot', 'utf-8')
        );
        decryptedVia = 'scrypt-passphrase';
      } catch {
        throw new Error('Falsche Recovery-Passphrase für PQC-Backup.');
      }
    }

    if (!cek) {
      throw new Error(
        'Backup konnte nicht entschlüsselt werden (Schlüssel stimmt nicht überein und keine Passphrase hinterlegt).'
      );
    }

    const plaintextBuf = aeadDecrypt(
      cipherSuite,
      cek,
      Buffer.from(envelope.ivB64, 'base64'),
      Buffer.from(envelope.ciphertextB64, 'base64'),
      Buffer.from(envelope.authTagB64, 'base64'),
      Buffer.from(envelope.aad, 'utf-8')
    );

    return {
      plaintext: plaintextBuf.toString('utf-8'),
      verifiedSignature: true,
      decryptedVia,
    };
  }
}
