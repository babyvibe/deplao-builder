# Third-party notices

Deplao is licensed under the PolyForm Shield License 1.0.0 (see [LICENSE](LICENSE)). This file lists the parts of Deplao
and of its installers that come under other licenses, with the notices those licenses ask for.

In an installed app, LICENSE, TRADEMARKS.md, this file and the license files named below are in the `licenses` folder of
the app's resources (`resources/licenses` on Windows and Linux, `Contents/Resources/licenses` inside the app on macOS).

## Code contributed under the MIT License

Some code in Deplao was contributed under the MIT License. Its notice:

```text
MIT License

Copyright (c) 2026 babyvibe

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Zalo calls

`src/services/zalo/calls` contains code ported from two projects under the BSD 3-Clause License:

- zcall-web (https://github.com/collyn/zcall-web), Copyright (c) 2026, zcall-web contributors;
- Zalo for Linux (https://github.com/VN-Linux-Family/zalo-for-linux), Copyright (c) 2024-now doandat943 and Việt Nam
  Linux Family.

Their full notices are in `src/services/zalo/calls/NOTICE` (in the app: `licenses/zalo-calls-NOTICE.txt`).

## Zalo phone sync

`src/services/zalo/mobileSync/zprotoModule.ts` contains code ported from zca-js (https://github.com/RFS-ADRENO/zca-js),
Copyright (c) 2024 - 2025 RFS-ADRENO, truong9c2208, JustKemForFun, under the MIT License: the permission notice printed
above, with this copyright line.

## Messenger and Instagram bridges

The installers include separate programs that Deplao starts and talks to over standard input and output:

- `fbchat-bridge-e2ee` and `fbchat-login-bridge` (Messenger), built from `src/bridge-e2ee`;
- `deplao-instagram-bridge` (Instagram), built from `src/bridge-instagram`.

They are licensed under the GNU Affero General Public License 3.0 (text in `src/bridge-e2ee/LICENSE`, in the app:
`licenses/AGPL-3.0.txt`) because they contain code from:

- mautrix-meta (https://github.com/mautrix/meta), AGPL-3.0;
- meta-messenger.js (https://github.com/yumi-team/meta-messenger.js), Copyright (c) 2026 Yumi Team, AGPL-3.0, through
  fbchat-v2;
- whatsmeow (https://github.com/tulir/whatsmeow), Copyright (c) Tulir Asokan, Mozilla Public License 2.0.

Source code: each release is built from https://github.com/babyvibe/deplao-builder at the tag of that release (for example
`v26.12.3`), folders `src/bridge-e2ee`, `src/bridge-instagram` and `src/bridge-core`, plus the submodule
`src/bridge-e2ee/meta` (mautrix-meta at the pinned commit). Build steps are in `src/bridge-e2ee/README.md`.

## WhatsApp bridge

`deplao-whatsapp-bridge`, built from `src/bridge-whatsapp`, is Deplao code under Deplao's license, linked with:

- whatsmeow (go.mau.fi/whatsmeow), Copyright (c) Tulir Asokan, Mozilla Public License 2.0 (https://mozilla.org/MPL/2.0/),
  used unmodified; its source is at https://github.com/tulir/whatsmeow, at the version pinned in
  `src/bridge-whatsapp/go.mod`;
- ncruces/go-sqlite3, Copyright (c) 2023 Nuno Cruces, MIT License (SQLite itself is in the public domain);
- lukechampine.com/adiantum, Copyright (c) 2019 Luke Champine, MIT License;
- golang.org/x modules, BSD 3-Clause License (see Go below).

Notice: `src/bridge-whatsapp/NOTICE` (in the app: `licenses/whatsapp-bridge-NOTICE.txt`).

## Facebook Page connector

`src/services/facebookPage`, the part of Deplao that connects a Facebook Page, is Deplao code, Copyright (C) 2026
babyvibe, written with mautrix-meta (https://github.com/mautrix/meta, AGPL-3.0) as a reference. It is licensed under the
GNU Affero General Public License, version 3 or later, with an exception that lets it be used and shared as a part of
Deplao while the rest of the app keeps its own license.

- License text: `src/services/facebookPage/LICENSE` (in the app: `licenses/facebook-page-LICENSE.txt`);
- exception: `src/services/facebookPage/LICENSE.exceptions` (in the app: `licenses/facebook-page-LICENSE-exceptions.txt`);
- notice: `src/services/facebookPage/NOTICE` (in the app: `licenses/facebook-page-NOTICE.txt`).

Source code: that folder in https://github.com/babyvibe/deplao-builder, at the tag of each release. It uses the npm
packages axios, ws and mime-types, each under the MIT License, unmodified.

## Bridge core, plugin SDK and plugin CLI

`src/bridge-core` (used by the WhatsApp and Instagram bridges), `packages/plugin-sdk` and `packages/plugin-cli` are
Copyright (c) 2026 babyvibe and licensed under the MIT License, text in `src/bridge-core/LICENSE` (in the app:
`licenses/bridge-core-LICENSE.txt`), `packages/plugin-sdk/LICENSE` and `packages/plugin-cli/LICENSE`.

## Go

The bridges are built with Go. The Go standard library, part of every bridge program, and the golang.org/x modules come
under this license:

```text
Copyright 2009 The Go Authors.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are
met:

   * Redistributions of source code must retain the above copyright
notice, this list of conditions and the following disclaimer.
   * Redistributions in binary form must reproduce the above
copyright notice, this list of conditions and the following disclaimer
in the documentation and/or other materials provided with the
distribution.
   * Neither the name of Google LLC nor the names of its
contributors may be used to endorse or promote products derived from
this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS
"AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT
LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR
A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT
OWNER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL,
SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT
LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE,
DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY
THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
(INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```

The other Go modules of each bridge are listed in its `go.mod` and `go.sum`, under their own licenses.

## FFmpeg

Deplao runs FFmpeg as a separate program for voice messages and video. The installers ship the FFmpeg build of the npm
package ffmpeg-static, licensed under the GNU General Public License 3.0 or later. Its license text and build notes are the
`.LICENSE` and `.README` files next to the program (`node_modules/ffmpeg-static/`, in the app under
`resources/app.asar.unpacked/`). FFmpeg source code: https://ffmpeg.org/download.html.

## Telegram library

Deplao uses GramJS (npm `telegram`, MIT License). GramJS depends on @cryptography/aes (Copyright Konstantin Darutkin,
GPL-3.0-or-later, https://github.com/spalt08/cryptography), which is installed and shipped with it, but Deplao does not
run it: at startup Deplao replaces the two GramJS modules that would load it with its own code
(`src/services/telegram/crypto`). The GPL-3.0 text ships with FFmpeg (see above).

## Electron and Chromium

The app runs on Electron (MIT License), which includes Chromium and other components. Their notices ship with the app in
`LICENSE.electron.txt` and `LICENSES.chromium.html`.

## npm packages

Deplao is built from many npm packages, listed in `package.json` and `package-lock.json`. Each keeps its own license,
mostly MIT, ISC, Apache-2.0 or BSD, and its license file is in its folder under `node_modules`. Of note: sharp
(Apache-2.0) uses libvips (LGPL-3.0-or-later), which ships as a separate shared library in the `@img/sharp-*` packages.

## MCP server libraries

The AI connection (MCP server, `src/services/mcp`) is built on these npm packages, shipped in the app's `node_modules`:

- `@modelcontextprotocol/server` and `@modelcontextprotocol/core` (https://github.com/modelcontextprotocol/typescript-sdk),
  the official MCP TypeScript SDK, Apache License 2.0. Some of its contributions are still under the MIT License,
  Copyright (c) 2024-2025 Model Context Protocol a Series of LF Projects, LLC. Both license texts are in the `LICENSE`
  file of each package;
- `@opentelemetry/api` (https://github.com/open-telemetry/opentelemetry-js), by the OpenTelemetry Authors, Apache License
  2.0, used by the SDK;
- zod (https://github.com/colinhacks/zod), Copyright (c) 2025 Colin McDonnell, MIT License;
- jsonc-parser (https://github.com/microsoft/node-jsonc-parser), Copyright (c) Microsoft, MIT License, used to add or
  remove Deplao in the config files of AI agents on this computer without disturbing their comments and formatting.

The Apache License 2.0 text is at https://www.apache.org/licenses/LICENSE-2.0 and in the `LICENSE` files named above.
Deplao uses these packages unmodified. The MCP client package (`@modelcontextprotocol/client`, Apache License 2.0) is a
development dependency used by tests only and is not part of the installers.

## Reading PDF and Excel files

- unpdf (https://github.com/unjs/unpdf), Copyright (c) 2023-PRESENT Johann Schopplich, MIT License. It contains PDF.js
  (https://github.com/mozilla/pdf.js), Copyright Mozilla Foundation, Apache License 2.0, with the image decoders PDF.js
  ships: OpenJPEG (BSD 2-Clause License), the JBIG2 decoder of PDFium (BSD 3-Clause License), qcms and Brotli (MIT
  License). Their license texts are in `node_modules/unpdf/dist/licenses/` (in the app under
  `resources/app.asar.unpacked/`);
- SheetJS Community Edition (npm `xlsx`, https://sheetjs.com), Copyright (C) 2012-present SheetJS LLC, Apache License 2.0.

Deplao uses these packages unmodified.

## Brand logos and icons

Names and logos of other services are trademarks of their owners and are shown only to name those services. Where they
come from is listed in `src/assets/brands/SOURCES.md`. Icon sets used there:

- Simple Icons (https://github.com/simple-icons/simple-icons), CC0 1.0;
- LobeHub Icons (https://github.com/lobehub/lobe-icons), Copyright (c) LobeHub, MIT License;
- Feather Icons (https://github.com/feathericons/feather), Copyright (c) 2013-2023 Cole Bemis, MIT License.

## MIT License text

The MIT License text that applies to the components above marked "MIT License", with their own copyright line:

```text
Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
