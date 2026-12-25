//! 디코드할 수 없는 그림 하나 때문에 PDF 내보내기 전체가 실패하지 않는다.
#![cfg(not(target_arch = "wasm32"))]
use rhwp::renderer::pdf::svg_to_pdf;

/// IDAT 압축 스트림이 깨진 1×1 RGBA PNG.
const BROKEN_PNG: &str =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGIAAQAABQABDQottAAAAABJRU5ErkJggg==";

/// 정상인 1×1 RGBA PNG.
const VALID_PNG: &str = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==";

fn export(png: &str) -> Vec<u8> {
    let svg = format!(
        r##"<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><rect width="10" height="10" fill="#000000"/><image x="20" y="20" width="10" height="10" href="data:image/png;base64,{png}"/></svg>"##
    );
    svg_to_pdf(&svg).expect("a broken image must not fail the export")
}

fn has_image_object(pdf: &[u8]) -> bool {
    pdf.windows(b"/Subtype /Image".len())
        .any(|w| w == b"/Subtype /Image")
}

#[test]
fn broken_raster_is_left_out_and_the_page_is_exported() {
    let pdf = export(BROKEN_PNG);
    assert!(pdf.starts_with(b"%PDF-"));
    assert!(!has_image_object(&pdf));
    assert!(has_image_object(&export(VALID_PNG)), "valid rasters stay");
}
