// Adapted from RustDesk libs/scrap/src/quartz/ffi.rs. See ../NOTICE.md.
use std::ffi::c_void;
pub type Ref = *mut c_void;
unsafe extern "C" {
    pub fn tiscord_screen_version() -> i32;
    pub fn tiscord_screen_open(
        id: u32,
        width: u16,
        height: u16,
        fps: u8,
        video: Ref,
        audio: Ref,
    ) -> Ref;
    pub fn tiscord_screen_close(handle: Ref);
}

#[link(name = "CoreGraphics", kind = "framework")]
unsafe extern "C" {
    pub fn CGPreflightScreenCaptureAccess() -> bool;
    pub fn CGRequestScreenCaptureAccess() -> bool;
    pub fn CGGetActiveDisplayList(max: u32, ids: *mut u32, count: *mut u32) -> i32;
    pub fn CGDisplayIsMain(display: u32) -> u32;
    pub fn CGDisplayCopyDisplayMode(display: u32) -> Ref;
    pub fn CGDisplayModeGetPixelWidth(mode: Ref) -> usize;
    pub fn CGDisplayModeGetPixelHeight(mode: Ref) -> usize;
    pub fn CGDisplayPixelsWide(display: u32) -> usize;
    pub fn CGDisplayPixelsHigh(display: u32) -> usize;
}

#[link(name = "IOSurface", kind = "framework")]
unsafe extern "C" {
    pub fn IOSurfaceGetWidth(surface: Ref) -> usize;
    pub fn IOSurfaceGetHeight(surface: Ref) -> usize;
    pub fn IOSurfaceGetBaseAddress(surface: Ref) -> *const u8;
    pub fn IOSurfaceGetBytesPerRow(surface: Ref) -> usize;
    pub fn IOSurfaceGetAllocSize(surface: Ref) -> usize;
    pub fn IOSurfaceLock(surface: Ref, options: u32, seed: *mut u32) -> i32;
    pub fn IOSurfaceUnlock(surface: Ref, options: u32, seed: *mut u32) -> i32;
}

#[link(name = "CoreFoundation", kind = "framework")]
unsafe extern "C" {
    pub fn CFRelease(cf: Ref);
}
