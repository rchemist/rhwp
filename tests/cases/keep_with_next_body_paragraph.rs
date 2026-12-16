//! 문단 모양 '다음 문단과 함께'(keep_with_next) — 본문 쪽 나눔.
//!
//! 쪽 끝에 제목만 남고 뒤 글이 다음 쪽으로 가면 제목도 함께 넘어간다.
#![cfg(not(target_arch = "wasm32"))]

use rhwp::wasm_api::HwpDocument;

const KEEP: &str = r#"{"keepWithNext":true}"#;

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

/// 1쪽을 넘칠 때까지 `L0`, `L1`, … 문단을 쌓는다. 마지막 문단만 2쪽에 있다.
fn overflowing_document() -> (HwpDocument, usize) {
    let mut core = HwpDocument::create_empty();
    core.create_blank_document_native().unwrap();
    core.insert_text_native(0, 0, 0, "L0;").unwrap();
    let mut last = 0;
    while core.page_count() == 1 {
        let length = core.document().sections[0].paragraphs[last]
            .text
            .chars()
            .count();
        core.split_paragraph_native(0, last, length, None).unwrap();
        last += 1;
        core.insert_text_native(0, last, 0, &format!("L{last};"))
            .unwrap();
    }
    (core, last)
}

#[test]
fn a_kept_paragraph_moves_to_the_next_page_with_its_follower() {
    let (mut core, last) = overflowing_document();
    let heading = format!("L{};", last - 1);
    let before = format!("L{};", last - 2);
    assert!(page_text(&core, 0).contains(&heading));

    core.apply_para_format_native(0, last - 1, KEEP).unwrap();

    assert!(!page_text(&core, 0).contains(&heading));
    assert!(page_text(&core, 1).starts_with(&heading));
    assert!(page_text(&core, 0).contains(&before));
}

#[test]
fn consecutive_kept_paragraphs_move_together() {
    let (mut core, last) = overflowing_document();
    core.apply_para_format_native(0, last - 2, KEEP).unwrap();
    core.apply_para_format_native(0, last - 1, KEEP).unwrap();

    assert!(page_text(&core, 1).starts_with(&format!("L{};L{};", last - 2, last - 1)));
}

#[test]
fn a_kept_paragraph_that_fits_with_its_follower_stays() {
    let (mut core, last) = overflowing_document();
    core.apply_para_format_native(0, last - 3, KEEP).unwrap();

    assert!(page_text(&core, 0).contains(&format!("L{};", last - 3)));
    assert_eq!(page_text(&core, 1), format!("L{last};"));
}
