//! The screenshot pipeline from `service.py`, reproducing Pillow 13's
//! arithmetic: PNG decode, `thumbnail((1280, 720), LANCZOS)` (box reduce
//! then fixed-point Lanczos), RGB WebP at quality 68 / method 4 through
//! libwebp, and the 32×18 bicubic greyscale signature of the saved WebP.

use std::path::Path;

use crate::py::{PyErr, PyResult};

/// Interleaved 8-bit pixels with 1, 3 or 4 bands.
#[derive(Clone, Debug, PartialEq)]
pub struct Image {
    pub width: usize,
    pub height: usize,
    pub bands: usize,
    pub data: Vec<u8>,
}

fn os_error(message: impl Into<String>) -> PyErr {
    // Pillow's decode failures are OSError subclasses (UnidentifiedImageError).
    PyErr::new("OSError", message)
}

pub fn decode_png(path: &Path) -> PyResult<Image> {
    let file = std::fs::File::open(path)?;
    let mut decoder = png::Decoder::new(std::io::BufReader::new(file));
    decoder.set_transformations(png::Transformations::EXPAND | png::Transformations::STRIP_16);
    let mut reader = decoder.read_info().map_err(|e| os_error(e.to_string()))?;
    let mut buffer = vec![0; reader.output_buffer_size().ok_or_else(|| os_error("image too large"))?];
    let info = reader.next_frame(&mut buffer).map_err(|e| os_error(e.to_string()))?;
    buffer.truncate(info.buffer_size());
    let (width, height) = (info.width as usize, info.height as usize);
    let image = match info.color_type {
        png::ColorType::Rgb => Image { width, height, bands: 3, data: buffer },
        png::ColorType::Rgba => Image { width, height, bands: 4, data: buffer },
        png::ColorType::Grayscale => {
            Image { width, height, bands: 3, data: buffer.iter().flat_map(|v| [*v, *v, *v]).collect() }
        }
        png::ColorType::GrayscaleAlpha => Image {
            width,
            height,
            bands: 4,
            data: buffer.chunks_exact(2).flat_map(|p| [p[0], p[0], p[0], p[1]]).collect(),
        },
        png::ColorType::Indexed => return Err(os_error("unexpanded palette image")),
    };
    Ok(image)
}

// --- Pillow Resample.c ----------------------------------------------------

const PRECISION_BITS: u32 = 32 - 8 - 2;

#[derive(Clone, Copy)]
pub enum Filter {
    Bicubic,
    Lanczos,
}

impl Filter {
    fn support(self) -> f64 {
        match self {
            Filter::Bicubic => 2.0,
            Filter::Lanczos => 3.0,
        }
    }

    fn apply(self, x: f64) -> f64 {
        match self {
            Filter::Bicubic => {
                let a = -0.5;
                let x = if x < 0.0 { -x } else { x };
                if x < 1.0 {
                    ((a + 2.0) * x - (a + 3.0)) * x * x + 1.0
                } else if x < 2.0 {
                    (((x - 5.0) * x + 8.0) * x - 4.0) * a
                } else {
                    0.0
                }
            }
            Filter::Lanczos => {
                if (-3.0..3.0).contains(&x) {
                    sinc(x) * sinc(x / 3.0)
                } else {
                    0.0
                }
            }
        }
    }
}

fn sinc(x: f64) -> f64 {
    if x == 0.0 {
        return 1.0;
    }
    let x = x * std::f64::consts::PI;
    x.sin() / x
}

/// `precompute_coeffs` + `normalize_coeffs_8bpc`: per output pixel the first
/// input index, the tap count and fixed-point weights.
fn coefficients(in_size: usize, in0: f32, in1: f32, out_size: usize, filter: Filter) -> (usize, Vec<(usize, usize)>, Vec<i32>) {
    let scale = (in1 - in0) as f64 / out_size as f64;
    let filterscale = if scale < 1.0 { 1.0 } else { scale };
    let support = filter.support() * filterscale;
    let ksize = support.ceil() as usize * 2 + 1;
    let mut bounds = Vec::with_capacity(out_size);
    let mut weights = vec![0i32; out_size * ksize];
    let mut prekk = vec![0f64; ksize];
    for xx in 0..out_size {
        let center = in0 as f64 + (xx as f64 + 0.5) * scale;
        let ss = 1.0 / filterscale;
        let mut xmin = (center - support + 0.5) as i64;
        if xmin < 0 {
            xmin = 0;
        }
        let mut xmax = (center + support + 0.5) as i64;
        if xmax > in_size as i64 {
            xmax = in_size as i64;
        }
        let taps = (xmax - xmin).max(0) as usize;
        let mut ww = 0.0;
        for (x, slot) in prekk.iter_mut().enumerate().take(taps) {
            let w = filter.apply((x as f64 + xmin as f64 - center + 0.5) * ss);
            *slot = w;
            ww += w;
        }
        for slot in prekk.iter_mut().take(taps) {
            if ww != 0.0 {
                *slot /= ww;
            }
        }
        for slot in prekk.iter_mut().skip(taps) {
            *slot = 0.0;
        }
        for x in 0..ksize {
            let value = prekk[x] * (1u32 << PRECISION_BITS) as f64;
            weights[xx * ksize + x] = if prekk[x] < 0.0 { (-0.5 + value) as i32 } else { (0.5 + value) as i32 };
        }
        bounds.push((xmin as usize, taps));
    }
    (ksize, bounds, weights)
}

fn clip8(value: i32) -> u8 {
    (value >> PRECISION_BITS).clamp(0, 255) as u8
}

/// `ImagingResample(im, (w, h), filter, box)` for 8-bit images.
pub fn resample(input: &Image, width: usize, height: usize, filter: Filter, area: [f32; 4]) -> Image {
    let bands = input.bands;
    let need_horizontal = width != input.width || area[0] != 0.0 || area[2] != width as f32;
    let need_vertical = height != input.height || area[1] != 0.0 || area[3] != height as f32;
    let (ksize_h, bounds_h, weights_h) = coefficients(input.width, area[0], area[2], width, filter);
    let (ksize_v, mut bounds_v, weights_v) = coefficients(input.height, area[1], area[3], height, filter);
    let first_row = bounds_v[0].0;
    let last_row = bounds_v[height - 1].0 + bounds_v[height - 1].1;
    let mut horizontal: Option<Image> = None;
    if need_horizontal {
        for bound in bounds_v.iter_mut() {
            bound.0 -= first_row;
        }
        let rows = last_row - first_row;
        let mut out = vec![0u8; width * rows * bands];
        for yy in 0..rows {
            let source = &input.data[(yy + first_row) * input.width * bands..];
            for (xx, (xmin, taps)) in bounds_h.iter().enumerate() {
                let k = &weights_h[xx * ksize_h..xx * ksize_h + ksize_h];
                for band in 0..bands {
                    let mut sum: i32 = 1 << (PRECISION_BITS - 1);
                    for x in 0..*taps {
                        sum = sum.wrapping_add((source[(x + xmin) * bands + band] as i32).wrapping_mul(k[x]));
                    }
                    out[(yy * width + xx) * bands + band] = clip8(sum);
                }
            }
        }
        horizontal = Some(Image { width, height: rows, bands, data: out });
    }
    let current: &Image = horizontal.as_ref().unwrap_or(input);
    if need_vertical {
        let mut out = vec![0u8; current.width * height * bands];
        for (yy, (ymin, taps)) in bounds_v.iter().enumerate() {
            let k = &weights_v[yy * ksize_v..yy * ksize_v + ksize_v];
            for xx in 0..current.width {
                for band in 0..bands {
                    let mut sum: i32 = 1 << (PRECISION_BITS - 1);
                    for y in 0..*taps {
                        let value = current.data[((y + ymin) * current.width + xx) * bands + band] as i32;
                        sum = sum.wrapping_add(value.wrapping_mul(k[y]));
                    }
                    out[(yy * current.width + xx) * bands + band] = clip8(sum);
                }
            }
        }
        return Image { width: current.width, height, bands, data: out };
    }
    current.clone()
}

/// `Image.reduce((xscale, yscale), box)` (C ImagingReduce with corners).
pub fn reduce(input: &Image, xscale: usize, yscale: usize, area: [usize; 4]) -> Image {
    let (x0, y0, w, h) = (area[0], area[1], area[2] - area[0], area[3] - area[1]);
    let bands = input.bands;
    let out_w = w.div_ceil(xscale);
    let out_h = h.div_ceil(yscale);
    let mut out = vec![0u8; out_w * out_h * bands];
    let pixel = |x: usize, y: usize, band: usize| input.data[(y * input.width + x) * bands + band] as u32;
    let mut block = |ox: usize, oy: usize, xs: std::ops::Range<usize>, ys: std::ops::Range<usize>, count: usize| {
        let multiplier = 1.0 / count as f64;
        let amend = (count / 2) as u32;
        for band in 0..bands {
            let mut sum = amend;
            for y in ys.clone() {
                for x in xs.clone() {
                    sum += pixel(x, y, band);
                }
            }
            out[(oy * out_w + ox) * bands + band] = (sum as f64 * multiplier) as u32 as u8;
        }
    };
    for oy in 0..h / yscale {
        let yy = y0 + oy * yscale;
        for ox in 0..w / xscale {
            let xx = x0 + ox * xscale;
            block(ox, oy, xx..xx + xscale, yy..yy + yscale, xscale * yscale);
        }
    }
    if w % xscale != 0 {
        let ox = w / xscale;
        for oy in 0..h / yscale {
            let yy = y0 + oy * yscale;
            block(ox, oy, x0 + ox * xscale..x0 + w, yy..yy + yscale, (w % xscale) * yscale);
        }
    }
    if h % yscale != 0 {
        let oy = h / yscale;
        for ox in 0..w / xscale {
            let xx = x0 + ox * xscale;
            block(ox, oy, xx..xx + xscale, y0 + oy * yscale..y0 + h, xscale * (h % yscale));
        }
    }
    if w % xscale != 0 && h % yscale != 0 {
        let (ox, oy) = (w / xscale, h / yscale);
        block(ox, oy, x0 + ox * xscale..x0 + w, y0 + oy * yscale..y0 + h, (w % xscale) * (h % yscale));
    }
    Image { width: out_w, height: out_h, bands, data: out }
}

fn premultiply(image: &mut Image) {
    for pixel in image.data.chunks_exact_mut(4) {
        let alpha = pixel[3] as u32;
        for value in pixel.iter_mut().take(3) {
            let temp = *value as u32 * alpha + 128;
            *value = (((temp >> 8) + temp) >> 8) as u8;
        }
    }
}

fn unpremultiply(image: &mut Image) {
    for pixel in image.data.chunks_exact_mut(4) {
        let alpha = pixel[3] as u32;
        if alpha == 255 || alpha == 0 {
            continue;
        }
        for value in pixel.iter_mut().take(3) {
            *value = ((255 * *value as u32) / alpha).min(255) as u8;
        }
    }
}

fn round_aspect(number: f64, key: impl Fn(i64) -> f64) -> i64 {
    let (floor, ceil) = (number.floor() as i64, number.ceil() as i64);
    let chosen = if key(ceil) < key(floor) { ceil } else { floor };
    chosen.max(1)
}

/// `Image.thumbnail(size, resample, reducing_gap=2.0)` for a PNG source.
pub fn thumbnail(input: Image, max_width: usize, max_height: usize, filter: Filter) -> Image {
    let (x, y) = (max_width as i64, max_height as i64);
    if x >= input.width as i64 && y >= input.height as i64 {
        return input;
    }
    let aspect = input.width as f64 / input.height as f64;
    let (fx, fy) = if x as f64 / y as f64 >= aspect {
        (round_aspect(y as f64 * aspect, |n| (aspect - n as f64 / y as f64).abs()), y)
    } else {
        (x, round_aspect(x as f64 / aspect, |n| if n == 0 { 0.0 } else { (aspect - x as f64 / n as f64).abs() }))
    };
    let (width, height) = (fx as usize, fy as usize);
    if (width, height) == (input.width, input.height) {
        return input;
    }
    let rgba = input.bands == 4;
    let mut working = input;
    if rgba {
        premultiply(&mut working);
    }
    let support = match filter {
        Filter::Bicubic => 2.0,
        Filter::Lanczos => 3.0,
    } - 0.5;
    let reducing_gap = 2.0;
    let (in_w, in_h) = (working.width as f64, working.height as f64);
    let factor_x = ((in_w / width as f64 / reducing_gap) as i64).max(0);
    let factor_y = ((in_h / height as f64 / reducing_gap) as i64).max(0);
    let factor_x = if factor_x == 0 { 1 } else { factor_x } as usize;
    let factor_y = if factor_y == 0 { 1 } else { factor_y } as usize;
    let mut area = [0f32, 0.0, in_w as f32, in_h as f32];
    if factor_x > 1 || factor_y > 1 {
        let scale_x = in_w / width as f64;
        let scale_y = in_h / height as f64;
        let support_x = support * scale_x;
        let support_y = support * scale_y;
        let safe = [
            ((0.0 - support_x) as i64).max(0) as usize,
            ((0.0 - support_y) as i64).max(0) as usize,
            (working.width as f64).min((in_w + support_x).ceil()) as usize,
            (working.height as f64).min((in_h + support_y).ceil()) as usize,
        ];
        working = reduce(&working, factor_x, factor_y, safe);
        area = [
            ((0.0 - safe[0] as f64) / factor_x as f64) as f32,
            ((0.0 - safe[1] as f64) / factor_y as f64) as f32,
            ((in_w - safe[0] as f64) / factor_x as f64) as f32,
            ((in_h - safe[1] as f64) / factor_y as f64) as f32,
        ];
    }
    let mut result = resample(&working, width, height, filter, area);
    if rgba {
        unpremultiply(&mut result);
    }
    result
}

pub fn to_rgb(image: &Image) -> Image {
    match image.bands {
        3 => image.clone(),
        4 => Image {
            width: image.width,
            height: image.height,
            bands: 3,
            data: image.data.chunks_exact(4).flat_map(|p| [p[0], p[1], p[2]]).collect(),
        },
        _ => Image { width: image.width, height: image.height, bands: 3, data: image.data.iter().flat_map(|v| [*v, *v, *v]).collect() },
    }
}

/// Pillow `convert("L")`: ITU-R 601-2 luma in 16.16 fixed point.
pub fn to_luma(image: &Image) -> Image {
    let data = image
        .data
        .chunks_exact(image.bands)
        .map(|p| ((p[0] as u32 * 19595 + p[1] as u32 * 38470 + p[2] as u32 * 7471 + 0x8000) >> 16) as u8)
        .collect();
    Image { width: image.width, height: image.height, bands: 1, data }
}

pub fn encode_webp(image: &Image, quality: f32, method: i32) -> PyResult<Vec<u8>> {
    let rgb = to_rgb(image);
    let mut config = webp::WebPConfig::new().map_err(|_| os_error("WebPConfigInit failed"))?;
    config.lossless = 0;
    config.quality = quality;
    config.alpha_quality = 100;
    config.method = method;
    config.exact = 0;
    let encoder = webp::Encoder::from_rgb(&rgb.data, rgb.width as u32, rgb.height as u32);
    let memory = encoder.encode_advanced(&config).map_err(|e| os_error(format!("cannot write file as WebP: {e:?}")))?;
    Ok(memory.to_vec())
}

pub fn decode_webp(bytes: &[u8]) -> PyResult<Image> {
    let decoded = webp::Decoder::new(bytes).decode().ok_or_else(|| os_error("cannot identify image file"))?;
    let bands = if decoded.is_alpha() { 4 } else { 3 };
    Ok(Image { width: decoded.width() as usize, height: decoded.height() as usize, bands, data: decoded.to_vec() })
}

pub fn webp_size(path: &Path) -> PyResult<(usize, usize)> {
    let bytes = std::fs::read(path)?;
    let features = webp::BitstreamFeatures::new(&bytes).ok_or_else(|| os_error("cannot identify image file"))?;
    Ok((features.width() as usize, features.height() as usize))
}

/// `convert_to_webp(source, destination)`.
pub fn convert_to_webp(source: &Path, destination: &Path) -> PyResult<()> {
    let image = decode_png(source)?;
    let small = thumbnail(image, 1280, 720, Filter::Lanczos);
    let bytes = encode_webp(&to_rgb(&small), 68.0, 4)?;
    std::fs::write(destination, bytes)?;
    Ok(())
}

/// `image_signature(path)`: 32×18 bicubic greyscale bytes as hex.
pub fn image_signature(path: &Path) -> PyResult<String> {
    let bytes = std::fs::read(path)?;
    let image = decode_webp(&bytes)?;
    let luma = to_luma(&image);
    let small = if luma.width == 32 && luma.height == 18 {
        luma
    } else {
        resample(&luma, 32, 18, Filter::Bicubic, [0.0, 0.0, luma.width as f32, luma.height as f32])
    };
    Ok(small.data.iter().map(|b| format!("{b:02x}")).collect())
}
