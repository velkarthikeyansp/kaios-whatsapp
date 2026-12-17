/* The three legacy __sync helpers that the static alsa-lib and the
 * toolchain's libstdc++ (both built for the toolchain's armv5te default) call
 * out of line, and that Rust's compiler_builtins does not provide. Built for
 * armv7-a, so they are native dmb / ldrex-strex sequences rather than libgcc's
 * kernel "kuser helper" calls. Asm labels give them the exact symbol names
 * without redeclaring GCC's builtins. */
void wa_sync_synchronize(void) __asm__("__sync_synchronize");
int wa_sync_add_and_fetch_4(volatile int *p, int v) __asm__("__sync_add_and_fetch_4");
int wa_sync_sub_and_fetch_4(volatile int *p, int v) __asm__("__sync_sub_and_fetch_4");

void wa_sync_synchronize(void) { __atomic_thread_fence(__ATOMIC_SEQ_CST); }
int wa_sync_add_and_fetch_4(volatile int *p, int v) { return __atomic_add_fetch(p, v, __ATOMIC_SEQ_CST); }
int wa_sync_sub_and_fetch_4(volatile int *p, int v) { return __atomic_sub_fetch(p, v, __ATOMIC_SEQ_CST); }
