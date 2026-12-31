#![cfg_attr(not(test), no_std)]
#![allow(non_snake_case)]

// No heap, host callbacks or payload copies. File descriptors and authorization stay with the caller.
#[cfg(not(test))]
#[panic_handler]
fn panic(_: &core::panic::PanicInfo) -> ! {
    loop {
        core::hint::spin_loop();
    }
}

// Each rule has the same scalar ABI on Wasm and JNI. Check for narrowing at the host boundary.
macro_rules! rule {
    ($name:ident ($($arg:ident),*) $body:block) => {
        #[cfg_attr(target_arch = "wasm32", no_mangle)]
        pub extern "C" fn $name($($arg: i32),*) -> i32 $body

        #[cfg(not(any(test, target_arch = "wasm32")))]
        mod $name {
            #[export_name = concat!("Java_fogsong_yoke_kernel_DeviceKernel_", stringify!($name))]
            pub extern "system" fn invoke(_env: *mut (), _class: *mut (), $($arg: i32),*) -> i32 {
                super::$name($($arg),*)
            }
        }
    };
}

#[macro_use]
mod machine;
pub mod channel;
pub mod file;
pub mod lan;
pub mod link;
pub mod node;
pub mod peer;
pub mod routing;
pub mod session;
pub mod storage;
pub mod surface;
pub mod transfer;
pub mod video;
mod video_size;
pub mod viewport;
pub mod workspace;

#[cfg(test)]
mod tests;
