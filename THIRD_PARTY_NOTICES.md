# Third-Party Notices — StrataFi Controller

**StrataFi Controller** verwendet die nachfolgend aufgeführten Open-Source- und Drittanbieter-Komponenten. Alle Versions- und Lizenzangaben entsprechen direkt den real installierten Abhängigkeiten und Laufzeitumgebungen.

---

## 1. Laufzeit-Abhängigkeiten (Node.js / Web-Oberfläche & Backend)

| Paket | Version | Lizenz | Autor / Urheber | Projektseite |
| :--- | :--- | :--- | :--- | :--- |
| `@noble/post-quantum` | `0.8.1` | MIT | Paul Miller | https://paulmillr.com/noble/ |
| `@google/genai` | `2.32.0` | Apache-2.0 | Google LLC | https://github.com/googleapis/js-genai |
| `@tailwindcss/vite` | `4.3.5` | MIT | Tailwind Labs, Inc. | https://tailwindcss.com |
| `@vitejs/plugin-react` | `6.4.0` | MIT | Evan You & Vite Contributors | https://github.com/vitejs/vite-plugin-react |
| `dotenv` | `17.4.2` | BSD-2-Clause | Scott Motte | https://github.com/motdotla/dotenv |
| `express` | `4.22.3` | MIT | TJ Holowaychuk & Express Contributors | https://expressjs.com/ |
| `lucide-react` | `0.546.0` | ISC | Eric Fennis & Lucide Contributors | https://lucide.dev |
| `motion` | `12.43.0` | MIT | Matt Perry & Motion Contributors | https://github.com/motiondivision/motion |
| `net-snmp` | `3.29.3` | MIT | Mark Abrahams | https://github.com/markabrahams/node-net-snmp |
| `react` | `19.3.1` | MIT | Meta Platforms, Inc. | https://react.dev/ |
| `react-dom` | `19.3.1` | MIT | Meta Platforms, Inc. | https://react.dev/ |
| `vite` | `8.4.6` | MIT | Evan You & Vite Contributors | https://vite.dev |

---

## 2. Build- & Entwicklungs-Abhängigkeiten

| Paket | Version | Lizenz | Autor / Urheber | Projektseite |
| :--- | :--- | :--- | :--- | :--- |
| `@types/express` | `4.17.25` | MIT | DefinitelyTyped Contributors | https://github.com/DefinitelyTyped/DefinitelyTyped |
| `@types/node` | `22.20.8` | MIT | DefinitelyTyped Contributors | https://github.com/DefinitelyTyped/DefinitelyTyped |
| `@types/react` | `19.3.4` | MIT | DefinitelyTyped Contributors | https://github.com/DefinitelyTyped/DefinitelyTyped |
| `@types/react-dom` | `19.3.0` | MIT | DefinitelyTyped Contributors | https://github.com/DefinitelyTyped/DefinitelyTyped |
| `autoprefixer` | `10.7.1` | MIT | Andrey Sitnik | https://github.com/postcss/autoprefixer |
| `esbuild` | `0.25.12` | MIT | Evan Wallace | https://github.com/evanw/esbuild |
| `tailwindcss` | `4.3.5` | MIT | Tailwind Labs, Inc. | https://tailwindcss.com |
| `tsx` | `4.23.16` | MIT | Hiroki Osame | https://tsx.hirok.io |
| `typescript` | `7.1.2` | Apache-2.0 | Microsoft Corporation | https://www.typescriptlang.org/ |

---

## 3. Container-, Windows- & Plattform-Laufzeiten

| Komponente | Verwendung | Lizenz | Anbieter / Projektseite |
| :--- | :--- | :--- | :--- |
| **Node.js 22 LTS** | JavaScript-Serverlaufzeit & `node:crypto` (X25519, AES-256-GCM, ChaCha20-Poly1305, HKDF-SHA-512, scrypt) | MIT | OpenJS Foundation — https://nodejs.org/ |
| **Alpine Linux (`node:22-alpine`)** | Basis-Container-Image inkl. `tzdata` (IANA Time Zone Database, Public Domain) | MIT / diverse OSS-Lizenzen | Alpine Linux Development Team — https://alpinelinux.org/ |
| **.NET 10 / ASP.NET Core Kestrel / Windows Forms** | Natives Windows x64 Visual Studio 2026 Controller-Projekt (`/vs2026/`) | MIT | Microsoft Corporation / .NET Foundation — https://dotnet.microsoft.com/ |
| **OpenSSL (via Node.js)** | Klassische TLS- und AEAD-Kryptografie-Primitive | Apache-2.0 | OpenSSL Software Foundation — https://www.openssl.org/ |

---

## 4. Kryptografische Standards & Spezifikationen

- **NIST FIPS 203 (ML-KEM-1024):** Module-Lattice-Based Key-Encapsulation Mechanism Standard (implementiert durch `@noble/post-quantum`).
- **NIST FIPS 204 (ML-DSA-87):** Module-Lattice-Based Digital Signature Standard (implementiert durch `@noble/post-quantum`).
- **RFC 7748 (X25519):** Elliptic Curves for Security (implementiert durch Node.js `node:crypto`).
- **NIST SP 800-38D (AES-256-GCM) & RFC 8439 (ChaCha20-Poly1305):** Authentifizierte symmetrische Verschlüsselung (AEAD).
- **RFC 5869 (HKDF-SHA-512) & RFC 7914 (scrypt):** Schlüsselableitung und Passwort-Härtung.
- **RFC 3414 / RFC 3416 (SNMPv3 / IF-MIB):** Authentifizierte und verschlüsselte Netzwerk-Telemetrie über UDP 161.

---

## 5. Lizenz-Kurzhinweise

- **MIT / ISC / BSD-2-Clause:** Freie Nutzung, Modifikation und Weiterverteilung unter Beibehaltung der jeweiligen Copyright- und Lizenzhinweise ohne Gewährleistung („AS IS“).
- **Apache-2.0:** Freie Nutzung und Weiterverteilung inkl. ausdrücklicher Patentlizenz unter Beibehaltung der Copyright- und NOTICE-Angaben.
- **Markenhinweis:** MikroTik und RouterOS sind eingetragene Marken der SIA Mikrotīkls. Docker, Portainer, GitHub und Windows sind Marken ihrer jeweiligen Rechteinhaber. StrataFi Controller ist ein unabhängiges Open-Source-/Self-Hosted-Projekt.
