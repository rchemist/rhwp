//! 캐시 미스로 막 만든 `HtmlImageElement`는 디코드 전이라 그 프레임에 그려지지 않는다.
//! 로드가 끝나면 호스트가 등록한 콜백을 한 번 불러 다시 그리게 한다.

mod host {
    use crate::renderer::pending_image_loads::PendingLoads;
    use wasm_bindgen::prelude::*;
    use wasm_bindgen::JsCast;
    use web_sys::HtmlImageElement;

    thread_local! {
        static PENDING: std::cell::RefCell<PendingLoads> =
            std::cell::RefCell::new(PendingLoads::default());
        static CALLBACK: std::cell::RefCell<Option<js_sys::Function>> =
            const { std::cell::RefCell::new(None) };
    }

    pub(crate) fn set_callback(callback: Option<js_sys::Function>) {
        CALLBACK.with(|c| *c.borrow_mut() = callback);
    }

    pub(crate) fn clear_pending() {
        PENDING.with(|p| p.borrow_mut().clear());
    }

    /// 로드가 끝나면 호스트 콜백을 부르도록 `img`에 핸들러를 단다.
    /// 콜백이 없으면 아무것도 하지 않는다(기존 동작 유지).
    pub(crate) fn watch(img: &HtmlImageElement, key: u64) {
        if CALLBACK.with(|c| c.borrow().is_none()) {
            return;
        }
        if !PENDING.with(|p| p.borrow_mut().start(key)) {
            return;
        }
        let on_load = Closure::once_into_js(move || {
            if PENDING.with(|p| p.borrow_mut().finish(key)) {
                let callback = CALLBACK.with(|c| c.borrow().clone());
                if let Some(callback) = callback {
                    let _ = callback.call0(&JsValue::NULL);
                }
            }
        });
        let on_error = Closure::once_into_js(move || {
            PENDING.with(|p| p.borrow_mut().finish(key));
        });
        img.set_onload(Some(on_load.unchecked_ref()));
        img.set_onerror(Some(on_error.unchecked_ref()));
    }
}

pub(crate) use host::{clear_pending, set_callback, watch};
