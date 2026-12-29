//! A machine consists solely of ordered i64 fields. Each adapter owns its
//! instance. No session identifiers, pointers or callbacks escape a call.

#[cfg(target_arch = "wasm32")]
static mut SCRATCH: [i64; 64] = [0; 64];

#[cfg(target_arch = "wasm32")]
#[no_mangle]
pub extern "C" fn scratch() -> *mut i64 {
    core::ptr::addr_of_mut!(SCRATCH).cast()
}

#[cfg(not(any(test, target_arch = "wasm32")))]
pub mod jni {
    use core::mem::{size_of, MaybeUninit};

    type Env = *mut *const Functions;
    type Array = *mut ();

    // Fixed indices in the JNI function table (jni.h). Use region copies:
    // no NDK dependency, pinning, JVM references or cross-runtime lifetimes.
    #[repr(C)]
    pub struct Functions {
        _before_length: [*const (); 171],
        length: unsafe extern "system" fn(Env, Array) -> i32, // 171
        _before_get: [*const (); 32],
        get: unsafe extern "system" fn(Env, Array, i32, i32, *mut i64), // 204
        _before_set: [*const (); 7],
        set: unsafe extern "system" fn(Env, Array, i32, i32, *const i64), // 212
    }

    // SAFETY: called only from the generated JNI methods. State is a repr(C)
    // sequence of i64 with no padding. Every bit pattern is valid. A non-null
    // LongArray of the exact size guarantees an in-bounds, total region copy.
    pub unsafe fn update<State>(env: Env, array: Array, f: impl FnOnce(&mut State) -> i32) -> i32 {
        let funcs = &**env;
        let n = (size_of::<State>() / size_of::<i64>()) as i32;
        if array.is_null() || (funcs.length)(env, array) != n {
            return i32::MIN;
        }
        let mut data = MaybeUninit::<State>::uninit();
        (funcs.get)(env, array, 0, n, data.as_mut_ptr().cast());
        let result = f(data.assume_init_mut());
        (funcs.set)(env, array, 0, n, data.as_ptr().cast());
        result
    }
}

macro_rules! machine {
    ($name:ident { $($field:ident),+ $(,)? }) => {
        #[derive(Clone, Default, Debug)]
        #[repr(C)]
        pub struct $name { $(pub $field: i64),+ }

        impl $name {
            #[cfg(target_arch = "wasm32")]
            #[export_name = concat!("step", stringify!($name))]
            pub extern "C" fn wasm_step(event: i32, a: i64, b: i64, c: i64, d: i64) -> i32 {
                const { assert!(core::mem::size_of::<Self>() <= 64 * 8); }
                // The synchronous Wasm module has no threads or host imports.
                // The adapter restores its own state before every call.
                let state = unsafe { &mut *crate::machine::scratch().cast::<Self>() };
                state.step(event, a, b, c, d)
            }

            #[cfg(not(any(test, target_arch = "wasm32")))]
            #[export_name = concat!("Java_fogsong_yoke_kernel_DeviceKernel_step", stringify!($name))]
            pub unsafe extern "system" fn jni_step(
                env: *mut *const crate::machine::jni::Functions, _object: *mut (), array: *mut (),
                event: i32, a: i64, b: i64, c: i64, d: i64,
            ) -> i32 {
                crate::machine::jni::update(env, array, |state: &mut Self| state.step(event, a, b, c, d))
            }
        }
    }
}
