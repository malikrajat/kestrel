//! Windows taskbar Jump List integration: quick task links and recent places.

use crate::JumpListLink;
use kestrel_core::KestrelError;
use std::path::Path;
use windows::core::{IUnknown, Interface, BSTR, GUID, PCWSTR};
use windows::Win32::Foundation::{PROPERTYKEY, RPC_E_CHANGED_MODE};
use windows::Win32::System::Com::StructuredStorage::{
    PropVariantClear, PROPVARIANT, PROPVARIANT_0, PROPVARIANT_0_0, PROPVARIANT_0_0_0,
};
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER,
    COINIT_APARTMENTTHREADED,
};
use windows::Win32::System::Variant::VT_BSTR;
use windows::Win32::UI::Shell::Common::{IObjectArray, IObjectCollection};
use windows::Win32::UI::Shell::PropertiesSystem::IPropertyStore;
use windows::Win32::UI::Shell::{
    DestinationList, EnumerableObjectCollection, ICustomDestinationList, IShellLinkW,
    SetCurrentProcessExplicitAppUserModelID, ShellLink,
};

const PKEY_TITLE: PROPERTYKEY = PROPERTYKEY {
    fmtid: GUID::from_u128(0xf29f85e0_4ff9_1068_ab91_08002b27b3d9),
    pid: 2,
};

fn wide(value: &str) -> Vec<u16> {
    value.encode_utf16().chain(std::iter::once(0)).collect()
}

struct ComGuard {
    should_uninitialize: bool,
}

impl ComGuard {
    fn new() -> Result<Self, KestrelError> {
        // SAFETY: null reserved pointer is valid for CoInitializeEx.
        let hr = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) };
        if hr.is_ok() {
            Ok(Self {
                should_uninitialize: true,
            })
        } else if hr == RPC_E_CHANGED_MODE {
            Ok(Self {
                should_uninitialize: false,
            })
        } else {
            Err(KestrelError::internal(format!(
                "COM initialization failed for jump list (HRESULT 0x{:08X}).",
                hr.0 as u32
            )))
        }
    }
}

impl Drop for ComGuard {
    fn drop(&mut self) {
        if self.should_uninitialize {
            // SAFETY: balances successful CoInitializeEx.
            unsafe { CoUninitialize() };
        }
    }
}

/// Associates the running process with the same AppUserModelID used by the
/// installer's Start Menu/taskbar shortcut so Jump Lists attach correctly.
pub fn set_app_user_model_id(app_id: &str) -> Result<(), KestrelError> {
    let app_id_wide = wide(app_id);
    // SAFETY: app_id_wide is NUL-terminated for the duration of the call.
    unsafe { SetCurrentProcessExplicitAppUserModelID(PCWSTR(app_id_wide.as_ptr())) }.map_err(
        |error| {
            KestrelError::internal("Could not set the Kestrel AppUserModelID.")
                .with_detail(error.to_string())
        },
    )
}

unsafe fn build_link_collection(
    exe: &Path,
    links: &[JumpListLink],
) -> Result<IObjectCollection, KestrelError> {
    let collection: IObjectCollection =
        unsafe { CoCreateInstance(&EnumerableObjectCollection, None, CLSCTX_INPROC_SERVER) }
            .map_err(|error| {
                KestrelError::internal("Could not create the jump list link collection.")
                    .with_detail(error.to_string())
            })?;
    let exe_wide = wide(&exe.to_string_lossy());
    for item in links {
        let link: IShellLinkW = unsafe { CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER) }
            .map_err(|error| {
                KestrelError::internal("Could not create a jump list shell link.")
                    .with_detail(error.to_string())
            })?;
        let args_wide = wide(&item.arguments);
        let title = if item.title.trim().is_empty() {
            item.description.clone()
        } else {
            item.title.clone()
        };
        let description_wide = wide(&item.description);
        unsafe {
            link.SetPath(PCWSTR(exe_wide.as_ptr())).map_err(|error| {
                KestrelError::internal("Could not set jump list task target.")
                    .with_detail(error.to_string())
            })?;
            link.SetArguments(PCWSTR(args_wide.as_ptr()))
                .map_err(|error| {
                    KestrelError::internal("Could not set jump list task arguments.")
                        .with_detail(error.to_string())
                })?;
            link.SetDescription(PCWSTR(description_wide.as_ptr()))
                .map_err(|error| {
                    KestrelError::internal("Could not set jump list task description.")
                        .with_detail(error.to_string())
                })?;
            link.SetIconLocation(PCWSTR(exe_wide.as_ptr()), 0)
                .map_err(|error| {
                    KestrelError::internal("Could not set jump list task icon.")
                        .with_detail(error.to_string())
                })?;
            // Jump List tasks/categories require System.Title (PKEY_Title);
            // IShellLink::SetDescription alone is not enough and AddUserTasks
            // rejects the item with E_INVALIDARG.
            let property_store: IPropertyStore = link.cast().map_err(|error| {
                KestrelError::internal("Could not open jump list item properties.")
                    .with_detail(error.to_string())
            })?;
            let title_inner = PROPVARIANT_0_0 {
                vt: VT_BSTR,
                wReserved1: 0,
                wReserved2: 0,
                wReserved3: 0,
                Anonymous: PROPVARIANT_0_0_0 {
                    bstrVal: std::mem::ManuallyDrop::new(BSTR::from(title)),
                },
            };
            let mut title_variant = PROPVARIANT {
                Anonymous: PROPVARIANT_0 {
                    Anonymous: std::mem::ManuallyDrop::new(title_inner),
                },
            };
            let set_title = property_store.SetValue(&PKEY_TITLE, &title_variant);
            let _ = PropVariantClear(&mut title_variant);
            set_title.map_err(|error| {
                KestrelError::internal("Could not set jump list task title.")
                    .with_detail(error.to_string())
            })?;
            property_store.Commit().map_err(|error| {
                KestrelError::internal("Could not commit jump list item properties.")
                    .with_detail(error.to_string())
            })?;
            let unknown: IUnknown = link.cast().map_err(|error| {
                KestrelError::internal("Could not add jump list task.")
                    .with_detail(error.to_string())
            })?;
            collection.AddObject(&unknown).map_err(|error| {
                KestrelError::internal("Could not append a jump list task.")
                    .with_detail(error.to_string())
            })?;
        }
    }
    Ok(collection)
}

/// Replaces Kestrel's Jump List with the supplied quick tasks and recent links.
pub fn update_jump_list(
    app_id: &str,
    exe: &Path,
    tasks: &[JumpListLink],
    recent: &[JumpListLink],
) -> Result<(), KestrelError> {
    let _com = ComGuard::new()?;
    let destination: ICustomDestinationList =
        unsafe { CoCreateInstance(&DestinationList, None, CLSCTX_INPROC_SERVER) }.map_err(
            |error| {
                KestrelError::internal("Could not create the Windows Jump List.")
                    .with_detail(error.to_string())
            },
        )?;
    let app_id_wide = wide(app_id);
    unsafe { destination.SetAppID(PCWSTR(app_id_wide.as_ptr())) }.map_err(|error| {
        KestrelError::internal("Could not set the Jump List application id.")
            .with_detail(error.to_string())
    })?;
    let mut min_slots = 0u32;
    // SAFETY: min_slots is valid writable memory; returned IObjectArray is owned.
    let _removed: IObjectArray =
        unsafe { destination.BeginList(&mut min_slots) }.map_err(|error| {
            KestrelError::internal("Could not begin the Windows Jump List update.")
                .with_detail(error.to_string())
        })?;
    let result = (|| -> Result<(), KestrelError> {
        let task_collection = unsafe { build_link_collection(exe, tasks) }?;
        let task_array: IObjectArray = task_collection.cast().map_err(|error| {
            KestrelError::internal("Could not prepare Jump List tasks.")
                .with_detail(error.to_string())
        })?;
        unsafe { destination.AddUserTasks(&task_array) }.map_err(|error| {
            KestrelError::internal("Could not add Jump List tasks.").with_detail(error.to_string())
        })?;
        if !recent.is_empty() {
            let recent_collection = unsafe { build_link_collection(exe, recent) }?;
            let recent_array: IObjectArray = recent_collection.cast().map_err(|error| {
                KestrelError::internal("Could not prepare Jump List recent items.")
                    .with_detail(error.to_string())
            })?;
            let recent_label = wide("Recent");
            unsafe { destination.AppendCategory(PCWSTR(recent_label.as_ptr()), &recent_array) }
                .map_err(|error| {
                    KestrelError::internal("Could not add Jump List recent items.")
                        .with_detail(error.to_string())
                })?;
        }
        unsafe { destination.CommitList() }.map_err(|error| {
            KestrelError::internal("Could not commit the Windows Jump List.")
                .with_detail(error.to_string())
        })
    })();
    if result.is_err() {
        let _ = unsafe { destination.AbortList() };
    }
    result
}
