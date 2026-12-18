# Capture sources

The capture adapters are based on [RustDesk's scrap tree at ef2179e](https://github.com/rustdesk/rustdesk/tree/ef2179ea044f90a36126b4b73949512cb20ff801/libs/scrap). The RustDesk project distributes its code under the [GNU Affero General Public License v3](https://github.com/rustdesk/rustdesk/blob/ef2179ea044f90a36126b4b73949512cb20ff801/LICENCE). Tiscord's [license](../../../../../LICENSE) accompanies this source tree.

- `gdi.rs` adapts `src/dxgi/gdi.rs` for windows-sys, scaled blits and top-down DIB reads.
- `quartz/` adapts `src/quartz/{display,ffi,frame,capturer}.rs` for bounded BGRA copies. Tiscord supplies frames with ScreenCaptureKit and adds optional audio.
- `x11.rs` follows `src/x11/{display,capturer}.rs` using RandR and x11rb replies in place of shared memory.

[The upstream scrap manifest](https://github.com/rustdesk/rustdesk/blob/ef2179ea044f90a36126b4b73949512cb20ff801/libs/scrap/Cargo.toml) credits Ram and identifies the original [scrap](https://github.com/quadrupleslap/scrap) library as MIT-licensed.

## MIT License

Copyright (c) Ram <quadrupleslap@gmail.com>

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
