//! 칸 폭을 한 칸씩 바꿔도 모든 칸의 글줄은 최종 폭으로 다시 나뉜다.
use rhwp::model::control::Control;
use rhwp::wasm_api::HwpDocument;

/// 같은 열의 칸을 한 칸씩 고치면 중간에는 격자 폭이 옛 값이다. 마지막 편집 뒤에는 모든 칸의
/// 글줄이 그 칸의 폭(좌우 안 여백 제외) 안에 있어야 한다.
#[test]
fn cell_lines_follow_the_final_width_after_one_cell_at_a_time_edits() {
    let mut doc = HwpDocument::create_empty();
    doc.create_blank_document_native().unwrap();
    let created: serde_json::Value =
        serde_json::from_str(&doc.create_table_native(0, 0, 0, 3, 6).unwrap()).unwrap();
    let para = created["paraIdx"].as_u64().unwrap() as usize;
    let control = created["controlIdx"].as_u64().unwrap() as usize;
    for row in 0..3 {
        doc.insert_text_in_cell_native(
            0,
            para,
            control,
            row * 6,
            0,
            0,
            "새솔군 도서관 통합 예약 시스템",
        )
        .unwrap();
    }
    for width in [15000u32, 9400, 7000] {
        for row in 0..3 {
            doc.set_cell_properties_native(
                0,
                para,
                control,
                row * 6,
                &format!("{{\"width\":{width}}}"),
            )
            .unwrap();
        }
        let Control::Table(table) = &doc.document().sections[0].paragraphs[para].controls[control]
        else {
            panic!("표");
        };
        for row in 0..3 {
            let cell = &table.cells[row * 6];
            let inner =
                width as i32 - i32::from(table.padding.left) - i32::from(table.padding.right);
            for line in &cell.paragraphs[0].line_segs {
                assert_eq!(
                    line.segment_width, inner,
                    "폭 {width}, {row}행: 옛 폭으로 남은 글줄"
                );
            }
        }
    }
}
