//! 관계형: HTML 붙여넣기의 표 채우기·칸 글자색 상속·가짜 글꼴 이름을 검사한다.
//! 합성 공개 API 계약 검사이며 px·쪽수 golden을 검사하지 않는다.
#![cfg(not(target_arch = "wasm32"))]

use rhwp::document_core::DocumentCore;
use rhwp::model::control::Control;
use rhwp::model::paragraph::Paragraph;
use rhwp::model::style::FillType;
use rhwp::model::table::Table;

const RED: u32 = 0x0000FF;
const GREEN: u32 = 0x008000;
const BLUE: u32 = 0xFF0000;

fn blank() -> DocumentCore {
    let mut core = DocumentCore::new_empty();
    core.create_blank_document_native()
        .expect("public blank document");
    core
}

fn paste(html: &str) -> DocumentCore {
    let mut core = blank();
    core.paste_html_native(0, 0, 0, html).expect("HTML paste");
    core
}

fn find_table(core: &DocumentCore) -> &Table {
    core.document().sections[0]
        .paragraphs
        .iter()
        .flat_map(|paragraph| &paragraph.controls)
        .find_map(|control| match control {
            Control::Table(table) => Some(table.as_ref()),
            _ => None,
        })
        .expect("pasted table")
}

/// (글, 글자색) 을 서식 구간마다 모은다. 중첩 표도 따라간다.
fn colored_runs(core: &DocumentCore, paragraphs: &[Paragraph], out: &mut Vec<(String, u32)>) {
    for paragraph in paragraphs {
        let units: Vec<u16> = paragraph.text.encode_utf16().collect();
        for (index, run) in paragraph.char_shapes.iter().enumerate() {
            let end = paragraph
                .char_shapes
                .get(index + 1)
                .map_or(units.len(), |next| next.start_pos as usize);
            let text = String::from_utf16_lossy(&units[run.start_pos as usize..end]);
            if !text.is_empty() {
                let shape = &core.document().doc_info.char_shapes[run.char_shape_id as usize];
                out.push((text, shape.text_color));
            }
        }
        for control in &paragraph.controls {
            if let Control::Table(table) = control {
                for cell in &table.cells {
                    colored_runs(core, &cell.paragraphs, out);
                }
            }
        }
    }
}

fn cell_runs(core: &DocumentCore) -> Vec<(String, u32)> {
    let mut out = Vec::new();
    for cell in &find_table(core).cells {
        colored_runs(core, &cell.paragraphs, &mut out);
    }
    out
}

#[test]
fn first_cell_fill_does_not_paint_the_whole_table() {
    let core = paste(
        r#"<table><tr><td style="background-color:#000000;color:#ffffff">dark</td><td>plain cell</td></tr></table>"#,
    );
    let table = find_table(&core);
    let fill_type = |id: u16| {
        core.document().doc_info.border_fills[usize::from(id) - 1]
            .fill
            .fill_type
    };
    assert_eq!(fill_type(table.cells[0].border_fill_id), FillType::Solid);
    assert_eq!(fill_type(table.cells[1].border_fill_id), FillType::None);
    assert_eq!(fill_type(table.border_fill_id), FillType::None);
}

#[test]
fn text_colour_on_cell_row_and_table_reaches_cell_runs() {
    let core = paste(
        r#"<table style="color:#0000ff"><tr style="color:#008000"><td style="color:#ff0000">cell</td><td>row</td></tr><tr><td>table</td><td style="color:rgb(255, 0, 0)">a<b>b</b><span style="color:#0000ff">c</span></td></tr></table>"#,
    );
    let expected = [
        ("cell", RED),
        ("row", GREEN),
        ("table", BLUE),
        ("a", RED),
        ("b", RED),
        ("c", BLUE),
    ]
    .map(|(text, color)| (text.to_string(), color));
    assert_eq!(cell_runs(&core), expected);
}

#[test]
fn inherited_colour_reaches_blocks_and_nested_tables_but_not_past_the_table() {
    let core = paste(
        r#"<table><tr><td style="color:#ff0000"><p>para</p><ul><li>item</li></ul><div>block</div><table><tr><td>inner</td><td style="color:#008000">own</td></tr></table></td><td>next</td></tr></table><p>after</p>"#,
    );
    let found = cell_runs(&core);
    for (text, color) in [
        ("para", RED),
        ("block", RED),
        ("inner", RED),
        ("own", GREEN),
        ("next", 0),
    ] {
        assert!(
            found.contains(&(text.to_string(), color)),
            "{text}: {found:?}"
        );
    }
    assert!(
        found.iter().any(|(t, c)| t.contains("item") && *c == RED),
        "{found:?}"
    );

    let after = core.document().sections[0]
        .paragraphs
        .iter()
        .find(|p| p.text == "after")
        .expect("paragraph after the table");
    let mut body = Vec::new();
    colored_runs(&core, std::slice::from_ref(after), &mut body);
    assert!(body.iter().all(|(_, color)| *color == 0), "{body:?}");
}

#[test]
fn webkit_pseudo_font_names_are_not_registered() {
    let names = |core: &DocumentCore| -> Vec<Vec<String>> {
        core.document()
            .doc_info
            .font_faces
            .iter()
            .map(|slot| slot.iter().map(|font| font.name.clone()).collect())
            .collect()
    };
    let mut core = blank();
    let before = names(&core);
    for family in [
        "-webkit-standard",
        "UICTFontTextStyleBody",
        "system-ui",
        "-apple-system",
        "&quot;-apple-system&quot;",
        "BlinkMacSystemFont",
        "ui-sans-serif, sans-serif",
        ".AppleSystemUIFont",
    ] {
        let html = format!(r#"<p><span style="font-family: {family};">글</span></p>"#);
        core.paste_html_native(0, 0, 0, &html).expect("HTML paste");
        assert_eq!(names(&core), before, "{family}");
    }
}

#[test]
fn entity_quoted_font_name_is_registered_without_the_entity() {
    let core = paste(
        r#"<p><span style="font-family: &quot;Synthetic Sans&quot;; color:#ff0000">글</span></p>"#,
    );
    let slot = &core.document().doc_info.font_faces[1];
    assert!(slot.iter().any(|font| font.name == "Synthetic Sans"));
    assert!(slot.iter().all(|font| !font.name.contains('&')));
}
