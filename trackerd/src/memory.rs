//! Return freed heap pages to the kernel.
//!
//! A day read builds a few tens of megabytes of JSON and a capture decodes a
//! 5120x1440 frame; glibc keeps those freed pages in its arenas, which would
//! leave the resident set near the request peak. `malloc_trim(0)` releases
//! every free page in every arena.

/// Release free heap memory after a large, short-lived working set.
pub fn release_free_memory() {
    #[cfg(all(target_os = "linux", target_env = "gnu"))]
    // SAFETY: malloc_trim takes no pointers, has no preconditions and is
    // thread-safe in glibc; it only walks the allocator's own free lists.
    // No safe wrapper exists in std or rustix, and without it the RSS target
    // cannot be met under glibc.
    unsafe {
        libc::malloc_trim(0);
    }
}

/// Bound glibc's arenas and pin its mmap threshold, called once at startup.
///
/// Each request thread would otherwise get its own arena, and a freed
/// screenshot buffer raises the dynamic mmap threshold so the next frame is
/// carved from (and retained in) the heap. A fixed 128 KiB threshold keeps
/// every frame-sized buffer in its own mapping, which returns on free.
pub fn configure_allocator() {
    #[cfg(all(target_os = "linux", target_env = "gnu"))]
    // SAFETY: mallopt takes two integers and only changes allocator tuning;
    // it is called before worker threads exist. There is no safe wrapper.
    unsafe {
        libc::mallopt(libc::M_ARENA_MAX, 2);
        libc::mallopt(libc::M_MMAP_THRESHOLD, 128 * 1024);
    }
}
