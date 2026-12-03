//! Isolated Win32 boundary; no Windows symbols enter a Linux build.
//! The pure helpers below (`exe_name_from_path`, `bgra_to_rgba`,
//! `write_rgba_png`) are portable so every platform's tests cover them.
use super::{ActiveWindow, ActivityCollector};
use crate::py::{PyErr, PyResult};
use std::path::Path;

pub struct WindowsCollector;

/// `C:\Program Files\Mozilla Firefox\firefox.exe` -> `firefox`: the last path
/// component, a trailing `.exe` removed (any case), lowercased.
pub fn exe_name_from_path(path: &str) -> Option<String> {
    let name = path.trim().rsplit(['\\', '/']).next()?.trim();
    let lower = name.to_lowercase();
    let stem = lower.strip_suffix(".exe").unwrap_or(&lower);
    (!stem.is_empty()).then(|| stem.to_string())
}

/// GDI hands back BGRA rows; PNG wants RGBA. Alpha from a screen DC is
/// undefined, so every pixel is made opaque.
pub fn bgra_to_rgba(pixels: &mut [u8]) {
    for pixel in pixels.chunks_exact_mut(4) {
        pixel.swap(0, 2);
        pixel[3] = 255;
    }
}

/// Encode tightly packed 8-bit RGBA rows as a PNG file.
pub fn write_rgba_png(path: &Path, width: u32, height: u32, rgba: &[u8]) -> PyResult<()> {
    if width == 0 || height == 0 || rgba.len() as u64 != u64::from(width) * u64::from(height) * 4 {
        return Err(PyErr::value("invalid screenshot dimensions"));
    }
    let failed = |e: png::EncodingError| PyErr::new("OSError", e.to_string());
    let file = std::io::BufWriter::new(std::fs::File::create(path)?);
    let mut encoder = png::Encoder::new(file, width, height);
    encoder.set_color(png::ColorType::Rgba);
    encoder.set_depth(png::BitDepth::Eight);
    let mut writer = encoder.write_header().map_err(failed)?;
    writer.write_image_data(rgba).map_err(failed)?;
    writer.finish().map_err(failed)
}

#[cfg(target_os = "windows")]
mod win32 {
    pub const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;
    pub const DESKTOP_READOBJECTS: u32 = 0x0001;
    pub const SM_XVIRTUALSCREEN: i32 = 76;
    pub const SM_YVIRTUALSCREEN: i32 = 77;
    pub const SM_CXVIRTUALSCREEN: i32 = 78;
    pub const SM_CYVIRTUALSCREEN: i32 = 79;
    pub const SRCCOPY: u32 = 0x00CC_0020;
    pub const CAPTUREBLT: u32 = 0x4000_0000;
    pub const DIB_RGB_COLORS: u32 = 0;
    pub const BI_RGB: u32 = 0;

    #[repr(C)]
    pub struct BitmapInfoHeader {
        pub size: u32,
        pub width: i32,
        pub height: i32,
        pub planes: u16,
        pub bit_count: u16,
        pub compression: u32,
        pub size_image: u32,
        pub x_pels_per_meter: i32,
        pub y_pels_per_meter: i32,
        pub clr_used: u32,
        pub clr_important: u32,
    }
    #[repr(C)]
    pub struct BitmapInfo {
        pub header: BitmapInfoHeader,
        pub colors: [u32; 1],
    }

    #[link(name = "user32")]
    extern "system" {
        pub fn GetForegroundWindow() -> isize;
        pub fn GetWindowTextW(w: isize, text: *mut u16, len: i32) -> i32;
        pub fn GetWindowThreadProcessId(w: isize, pid: *mut u32) -> u32;
        pub fn OpenInputDesktop(flags: u32, inherit: i32, access: u32) -> isize;
        pub fn CloseDesktop(desktop: isize) -> i32;
        pub fn GetSystemMetrics(index: i32) -> i32;
        pub fn GetDC(window: isize) -> isize;
        pub fn ReleaseDC(window: isize, dc: isize) -> i32;
    }
    #[link(name = "kernel32")]
    extern "system" {
        pub fn OpenProcess(access: u32, inherit: i32, pid: u32) -> isize;
        pub fn QueryFullProcessImageNameW(process: isize, flags: u32, name: *mut u16, size: *mut u32) -> i32;
        pub fn CloseHandle(handle: isize) -> i32;
    }
    #[link(name = "gdi32")]
    extern "system" {
        pub fn CreateCompatibleDC(dc: isize) -> isize;
        pub fn CreateCompatibleBitmap(dc: isize, width: i32, height: i32) -> isize;
        pub fn SelectObject(dc: isize, object: isize) -> isize;
        pub fn BitBlt(dest: isize, x: i32, y: i32, w: i32, h: i32, src: isize, sx: i32, sy: i32, rop: u32) -> i32;
        pub fn GetDIBits(dc: isize, bitmap: isize, start: u32, lines: u32, bits: *mut u8, info: *mut BitmapInfo, usage: u32) -> i32;
        pub fn DeleteObject(object: isize) -> i32;
        pub fn DeleteDC(dc: isize) -> i32;
    }

    /// Full image path of `pid`, or None when the process cannot be opened
    /// (access denied for elevated or protected processes) or queried.
    pub fn process_image(pid: u32) -> Option<String> {
        unsafe {
            let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if process == 0 {
                return None;
            }
            let mut buffer = vec![0u16; 32768]; // the longest NT path, off the stack
            let mut size = buffer.len() as u32;
            let ok = QueryFullProcessImageNameW(process, 0, buffer.as_mut_ptr(), &mut size);
            CloseHandle(process);
            (ok != 0).then(|| String::from_utf16_lossy(&buffer[..(size as usize).min(buffer.len())]))
        }
    }
}

/// Copy the whole virtual desktop (every monitor) into a PNG with GDI.
#[cfg(target_os = "windows")]
pub fn capture_screen_png(path: &Path) -> PyResult<()> {
    use win32::*;
    let failed = |what: &str| PyErr::new("OSError", format!("screen capture failed: {what}"));
    let (x, y, width, height) = unsafe {
        (
            GetSystemMetrics(SM_XVIRTUALSCREEN),
            GetSystemMetrics(SM_YVIRTUALSCREEN),
            GetSystemMetrics(SM_CXVIRTUALSCREEN),
            GetSystemMetrics(SM_CYVIRTUALSCREEN),
        )
    };
    // 32768 px a side and 256 Mpx in total bound the buffer below 1 GiB.
    if width <= 0 || height <= 0 || width > 32768 || height > 32768 || (width as u64) * (height as u64) > 256 << 20 {
        return Err(failed("no screen"));
    }
    let mut pixels = vec![0u8; width as usize * height as usize * 4];
    unsafe {
        let screen = GetDC(0);
        if screen == 0 {
            return Err(failed("GetDC"));
        }
        let memory = CreateCompatibleDC(screen);
        let bitmap = if memory != 0 { CreateCompatibleBitmap(screen, width, height) } else { 0 };
        let mut copied = false;
        if bitmap != 0 {
            let previous = SelectObject(memory, bitmap);
            if BitBlt(memory, 0, 0, width, height, screen, x, y, SRCCOPY | CAPTUREBLT) != 0 {
                let mut info = BitmapInfo {
                    header: BitmapInfoHeader {
                        size: std::mem::size_of::<BitmapInfoHeader>() as u32,
                        width,
                        height: -height, // negative: top-down rows
                        planes: 1,
                        bit_count: 32,
                        compression: BI_RGB,
                        size_image: 0,
                        x_pels_per_meter: 0,
                        y_pels_per_meter: 0,
                        clr_used: 0,
                        clr_important: 0,
                    },
                    colors: [0],
                };
                // The bitmap must not stay selected into a DC while GetDIBits reads it.
                SelectObject(memory, previous);
                copied = GetDIBits(memory, bitmap, 0, height as u32, pixels.as_mut_ptr(), &mut info, DIB_RGB_COLORS)
                    == height;
            } else {
                SelectObject(memory, previous);
            }
            DeleteObject(bitmap);
        }
        if memory != 0 {
            DeleteDC(memory);
        }
        ReleaseDC(0, screen);
        if !copied {
            return Err(failed("BitBlt/GetDIBits"));
        }
    }
    bgra_to_rgba(&mut pixels);
    write_rgba_png(path, width as u32, height as u32, &pixels)
}

impl ActivityCollector for WindowsCollector {
    fn name(&self) -> &'static str {
        "windows"
    }
    fn active_window(&mut self) -> PyResult<Option<ActiveWindow>> {
        #[cfg(target_os = "windows")]
        unsafe {
            use win32::*;
            let window = GetForegroundWindow();
            if window == 0 {
                return Ok(None);
            }
            let mut text = [0u16; 1024];
            let mut pid = 0;
            let len = GetWindowTextW(window, text.as_mut_ptr(), text.len() as i32);
            GetWindowThreadProcessId(window, &mut pid);
            let name = process_image(pid)
                .and_then(|path| exe_name_from_path(&path))
                .unwrap_or_else(|| format!("pid:{pid}"));
            return Ok(Some(ActiveWindow {
                app: name.clone(),
                process_name: name,
                pid: Some(pid as i64),
                title: String::from_utf16_lossy(&text[..len.max(0) as usize]),
                ..Default::default()
            }));
        }
        #[allow(unreachable_code)]
        Ok(None)
    }
    fn idle_ms(&mut self) -> PyResult<Option<u64>> {
        #[cfg(target_os = "windows")]
        unsafe {
            #[repr(C)]
            struct LastInput {
                size: u32,
                time: u32,
            }
            #[link(name = "user32")]
            extern "system" {
                fn GetLastInputInfo(info: *mut LastInput) -> i32;
            }
            #[link(name = "kernel32")]
            extern "system" {
                fn GetTickCount() -> u32;
            }
            let mut input = LastInput {
                size: std::mem::size_of::<LastInput>() as u32,
                time: 0,
            };
            return Ok(if GetLastInputInfo(&mut input) != 0 {
                Some(GetTickCount().wrapping_sub(input.time) as u64)
            } else {
                None
            });
        }
        #[allow(unreachable_code)]
        Ok(None)
    }
    fn is_locked(&mut self) -> PyResult<Option<bool>> {
        // The secure (Winlogon) desktop takes input while locked, and a user
        // process cannot open it: no handle means locked.
        #[cfg(target_os = "windows")]
        unsafe {
            use win32::*;
            let desktop = OpenInputDesktop(0, 0, DESKTOP_READOBJECTS);
            if desktop != 0 {
                CloseDesktop(desktop);
            }
            return Ok(Some(desktop == 0));
        }
        #[allow(unreachable_code)]
        Ok(None)
    }
}
