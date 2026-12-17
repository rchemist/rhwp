//! '다음 문단과 함께' — 줄 위치 없이 저장·다시 연 문서(앱이 쓴 HWPX)에서도 제목이 뒤 글과 같은 쪽에 온다.
//!
//! 줄 위치(`line_segs`)가 비어 있으면 제목 뒤 글이 들어갈 자리를 0 으로 잡았고, 제목 바로 앞의
//! 떠 있는 표 높이는 흐름에 더해지기 전이라 빼고 쟀다. 둘 다 제목만 쪽 끝에 남겼다.
#![cfg(not(target_arch = "wasm32"))]

use rhwp::wasm_api::HwpDocument;

const KEEP: &str = r#"{"keepWithNext":true}"#;
const HEADING: &str = "HEADMARK;";

fn page_text(core: &HwpDocument, page: u32) -> String {
    let svg = core.render_page_svg_native(page).unwrap();
    let mut out = String::new();
    let mut rest = svg.as_str();
    while let Some(start) = rest.find("<text") {
        let Some(open_end) = rest[start..].find('>') else {
            break;
        };
        let after = &rest[start + open_end + 1..];
        let Some(close) = after.find("</text>") else {
            break;
        };
        out.push_str(&after[..close]);
        rest = &after[close..];
    }
    out.chars().filter(|c| !c.is_whitespace()).collect()
}

/// 채움 문단 `filler`개 + 제목(다음 문단과 함께) + 여러 줄 본문 문단을 만들어 저장하고 다시 연다.
fn reopened(filler: usize) -> HwpDocument {
    let mut core = HwpDocument::create_empty();
    core.create_blank_document_native().unwrap();
    core.insert_text_native(0, 0, 0, "F0;").unwrap();
    for index in 1..=filler {
        let length = core.document().sections[0].paragraphs[index - 1]
            .text
            .chars()
            .count();
        core.split_paragraph_native(0, index - 1, length, None)
            .unwrap();
        core.insert_text_native(0, index, 0, &format!("F{index};"))
            .unwrap();
    }
    let length = core.document().sections[0].paragraphs[filler]
        .text
        .chars()
        .count();
    core.split_paragraph_native(0, filler, length, None)
        .unwrap();
    core.insert_text_native(0, filler + 1, 0, HEADING).unwrap();
    core.split_paragraph_native(0, filler + 1, HEADING.chars().count(), None)
        .unwrap();
    let body = "본문 문장이 길게 이어져서 여러 줄을 차지합니다. ".repeat(12);
    core.insert_text_native(0, filler + 2, 0, &body).unwrap();
    // 쪼갠 문단은 속성을 물려받으므로 제목에만 나중에 건다.
    core.apply_para_format_native(0, filler + 1, KEEP).unwrap();
    let bytes = strip_line_positions(&core.export_hwpx_native().unwrap());
    HwpDocument::from_bytes(&bytes).unwrap()
}

/// 앱이 쓴 HWPX 처럼 모든 문단에서 `linesegarray`(저장 줄 위치)를 뺀다.
fn strip_line_positions(hwpx: &[u8]) -> Vec<u8> {
    use std::io::{Read, Write};
    let mut archive = zip::ZipArchive::new(std::io::Cursor::new(hwpx)).unwrap();
    let mut out = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    let options = zip::write::SimpleFileOptions::default();
    for index in 0..archive.len() {
        let mut file = archive.by_index(index).unwrap();
        let name = String::from_utf8(file.name_raw().to_vec()).unwrap();
        let mut data = Vec::new();
        file.read_to_end(&mut data).unwrap();
        if name.starts_with("Contents/section") && name.ends_with(".xml") {
            let mut text = String::from_utf8(data).unwrap();
            while let Some(start) = text.find("<hp:linesegarray") {
                let close = "</hp:linesegarray>";
                let end = match text[start..].find(close) {
                    Some(at) => start + at + close.len(),
                    // 자기 닫힘 태그
                    None => start + text[start..].find("/>").unwrap() + 2,
                };
                text.replace_range(start..end, "");
            }
            data = text.into_bytes();
        }
        out.start_file(name, options).unwrap();
        out.write_all(&data).unwrap();
    }
    out.finish().unwrap().into_inner()
}

#[test]
fn a_heading_is_never_left_alone_at_a_page_bottom_after_reopening() {
    let mut checked = 0;
    let mut stranded = Vec::new();
    for filler in 20..70 {
        let core = reopened(filler);
        if core.page_count() < 2 {
            continue;
        }
        checked += 1;
        for page in 0..core.page_count() - 1 {
            if page_text(&core, page).ends_with(HEADING) {
                stranded.push((filler, page));
            }
        }
    }
    assert!(checked > 5, "too few multi-page documents: {checked}");
    assert!(
        stranded.is_empty(),
        "heading alone at a page bottom: {stranded:?}"
    );
}

/// 앱이 쓰는 모양의 합성 HWPX(줄 위치 없음, 글자처럼 취급하지 않는 표 + 개요 제목 + 긴 본문).
/// 채움 문단 28개이면 표 바로 뒤 제목이 1쪽 맨 아래에 홀로 남고 본문은 2쪽에서 시작했다
/// (27개는 본문 첫 줄이 1쪽에 들어가 제목이 홀로 남지 않는다).
#[test]
fn a_heading_after_a_floating_table_moves_with_its_text() {
    let path = format!(
        "{}/tests/fixtures/keep_with_next_float_table/filler-28.hwpx",
        env!("CARGO_MANIFEST_DIR")
    );
    let core = HwpDocument::from_bytes(&std::fs::read(path).unwrap()).unwrap();
    assert!(core.page_count() >= 2);
    assert!(
        !page_text(&core, 0).ends_with("1.1합성제목"),
        "the heading is alone at the bottom of page 1"
    );
    assert!(page_text(&core, 1).contains("1.1합성제목"));
}
