//! Best-effort hardware inspection. Probes never load models or require root.
use serde_json::{json, Value};
use std::io::Read;
use std::path::Path;
use std::time::Duration;
#[derive(Clone, Debug, PartialEq)]
pub struct HardwareProfile {
    pub cpu_cores: usize,
    pub ram_mb: u64,
    pub os: String,
    pub arch: String,
    pub gpu_name: Option<String>,
    pub vram_mb: Option<u64>,
    pub accelerator: String,
}
impl HardwareProfile {
    pub fn value(&self) -> Value {
        json!({"cpu_cores":self.cpu_cores,"ram_mb":self.ram_mb,"os":self.os,"arch":self.arch,
            "gpu_name":self.gpu_name,"vram_mb":self.vram_mb,"accelerator":self.accelerator})
    }
}
fn small_file(path: &Path) -> Option<String> {
    let mut bytes = Vec::new();
    std::fs::File::open(path).ok()?.take(16_384).read_to_end(&mut bytes).ok()?;
    String::from_utf8(bytes).ok()
}
fn probe(args: &[&str]) -> Option<String> {
    super::provider::run_command(args, &[], Duration::from_millis(1200), 16_384)
        .ok()
        .and_then(|v| String::from_utf8(v).ok())
        .map(|s| s.trim().into())
}
/// Parse nvidia-smi CSV and select the GPU with the most reported memory.
pub fn parse_nvidia_smi(output: &str) -> Option<(String, u64)> {
    output.lines().filter_map(|line| {
        let (name, mb) = line.rsplit_once(',')?;
        let name = name.trim();
        let mb = mb.trim().parse::<u64>().ok().filter(|n| *n > 0)?;
        (!name.is_empty()).then(|| (name.chars().take(256).collect(), mb))
    }).max_by_key(|(_, mb)| *mb)
}

/// Parse name and adapter RAM in bytes from bounded CIM/WMIC output.
pub fn parse_wmic_or_ps_gpu(output: &str) -> Option<(String, Option<u64>)> {
    let mut candidates = Vec::new();
    let (mut name, mut ram) = (None, None);
    for line in output.lines().chain(std::iter::once("")) {
        let line = line.trim();
        if let Some((n, bytes)) = line.split_once('|') {
            if !n.trim().is_empty() {
                candidates.push((n.trim().chars().take(256).collect(), bytes.trim().parse::<u64>().ok().filter(|n| *n > 0).map(|n| n / 1_048_576)));
            }
        } else if let Some((key, value)) = line.split_once('=') {
            match key.trim().to_ascii_lowercase().as_str() {
                "name" => name = Some(value.trim().to_string()),
                "adapterram" => ram = value.trim().parse::<u64>().ok().filter(|n| *n > 0).map(|n| n / 1_048_576),
                _ => {}
            }
        } else if line.is_empty() {
            if let Some(n) = name.take().filter(|n| !n.is_empty()) {
                candidates.push((n.chars().take(256).collect(), ram.take()));
            }
            ram = None;
        }
    }
    candidates.into_iter().max_by_key(|(_, mb)| mb.unwrap_or(0))
}

#[cfg(target_os = "windows")]
fn physical_ram_mb() -> u64 {
    #[repr(C)]
    struct MemoryStatusEx {
        length: u32, memory_load: u32, total_phys: u64, avail_phys: u64,
        total_page_file: u64, avail_page_file: u64, total_virtual: u64,
        avail_virtual: u64, avail_extended_virtual: u64,
    }
    #[link(name = "kernel32")]
    extern "system" { fn GlobalMemoryStatusEx(status: *mut MemoryStatusEx) -> i32; }
    let mut status = MemoryStatusEx { length: std::mem::size_of::<MemoryStatusEx>() as u32,
        memory_load: 0, total_phys: 0, avail_phys: 0, total_page_file: 0,
        avail_page_file: 0, total_virtual: 0, avail_virtual: 0, avail_extended_virtual: 0 };
    if unsafe { GlobalMemoryStatusEx(&mut status) } != 0 { status.total_phys / 1_048_576 } else { 0 }
}
pub fn scan_hardware() -> HardwareProfile {
    let mut hw = HardwareProfile {
        cpu_cores: std::thread::available_parallelism().map(usize::from).unwrap_or(1),
        ram_mb: 0,
        os: std::env::consts::OS.into(),
        arch: std::env::consts::ARCH.into(),
        gpu_name: None,
        vram_mb: None,
        accelerator: "cpu".into(),
    };
    if cfg!(target_os = "linux") {
        hw.ram_mb = small_file(Path::new("/proc/meminfo"))
            .and_then(|s| {
                s.lines().find(|l| l.starts_with("MemTotal:")).and_then(|l| l.split_whitespace().nth(1)).and_then(|s| s.parse::<u64>().ok())
            })
            .unwrap_or(0)
            / 1024;
        if let Some(output) = probe(&["nvidia-smi", "--query-gpu=name,memory.total", "--format=csv,noheader,nounits"]) {
            if let Some((name, mb)) = parse_nvidia_smi(&output) {
                hw.gpu_name = Some(name);
                hw.vram_mb = Some(mb);
                hw.accelerator = "cuda".into();
            }
        }
        if hw.accelerator == "cpu" {
            if let Ok(cards) = std::fs::read_dir("/sys/class/drm") {
                for card in cards.flatten().take(128) {
                    let name = card.file_name().to_string_lossy().into_owned();
                    if !name.starts_with("card") || !name[4..].bytes().all(|b| b.is_ascii_digit()) {
                        continue;
                    }
                    let device = card.path().join("device");
                    if small_file(&device.join("vendor")).is_none_or(|v| v.trim() != "0x1002") {
                        continue;
                    }
                    if let Some(bytes) = small_file(&device.join("mem_info_vram_total")).and_then(|s| s.trim().parse::<u64>().ok()) {
                        let mb = bytes / (1024 * 1024);
                        if hw.vram_mb.is_none_or(|old| mb > old) {
                            hw.vram_mb = Some(mb);
                            hw.gpu_name = Some("AMD GPU".into());
                            hw.accelerator = "rocm".into();
                        }
                    }
                }
            }
        }
    } else if cfg!(target_os = "macos") {
        hw.ram_mb = probe(&["sysctl", "-n", "hw.memsize"]).and_then(|s| s.parse::<u64>().ok()).unwrap_or(0) / (1024 * 1024);
        let brand = probe(&["sysctl", "-n", "machdep.cpu.brand_string"]);
        if hw.arch == "aarch64" || hw.arch == "arm64" {
            hw.accelerator = "apple_silicon".into();
            hw.gpu_name = brand.or_else(|| Some("Apple Silicon".into()));
            hw.vram_mb = Some(hw.ram_mb);
        }
    }
    #[cfg(target_os = "windows")]
    {
        hw.ram_mb = physical_ram_mb();
        if let Some((name, mb)) = probe(&["nvidia-smi", "--query-gpu=name,memory.total", "--format=csv,noheader,nounits"]).and_then(|s| parse_nvidia_smi(&s)) {
            hw.gpu_name = Some(name);
            hw.vram_mb = Some(mb);
            hw.accelerator = "cuda".into();
        } else if let Some((name, mb)) = probe(&["powershell", "-NoProfile", "-NonInteractive", "-Command", "Get-CimInstance Win32_VideoController | ForEach-Object { Write-Output ($_.Name + '|' + $_.AdapterRAM) }"]).and_then(|s| parse_wmic_or_ps_gpu(&s)) {
            hw.gpu_name = Some(name);
            hw.vram_mb = mb;
            hw.accelerator = "directml".into();
        }
    }
    hw
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn gpu_outputs_and_windows_fit() {
        assert_eq!(parse_nvidia_smi("bad\nGPU A, 4096\nGPU B, 8192\n"), Some(("GPU B".into(), 8192)));
        assert_eq!(parse_nvidia_smi("GPU, N/A"), None);
        assert_eq!(parse_wmic_or_ps_gpu("Intel GPU|1073741824\nAMD GPU|8589934592"), Some(("AMD GPU".into(), Some(8192))));
        assert_eq!(parse_wmic_or_ps_gpu("AdapterRAM=0\nName=Intel GPU\n\n"), Some(("Intel GPU".into(), None)));
        let hw = HardwareProfile { cpu_cores: 8, ram_mb: 16384, os: "windows".into(), arch: "x86_64".into(), gpu_name: Some("GPU".into()), vram_mb: Some(8192), accelerator: "directml".into() };
        assert_eq!(super::super::catalogue::recommended_id(&super::super::catalogue::score_catalogue(&hw, &[])).as_deref(), Some("qwen3-vl:8b"));
    }
}
