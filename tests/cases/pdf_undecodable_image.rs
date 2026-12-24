//! 디코드할 수 없는 그림 하나 때문에 PDF 내보내기 전체가 실패하지 않는다.
#![cfg(not(target_arch = "wasm32"))]
use rhwp::renderer::pdf::svg_to_pdf;

/// IDAT 압축 스트림이 깨진 1×1 RGBA PNG.
const BROKEN_PNG: &str = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGIAAQAABQABDQottAAAAABJRU5ErkJggg==";

#[test]
fn broken_raster_is_left_out_and_the_page_is_exported() {
    let svg = format!(
        r##"<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><rect width="10" height="10" fill="#000000"/><image x="20" y="20" width="10" height="10" href="data:image/png;base64,{BROKEN_PNG}"/></svg>"##
    );
    let pdf = svg_to_pdf(&svg).expect("broken image must not fail the export");
    assert!(pdf.starts_with(b"%PDF-"));
}
