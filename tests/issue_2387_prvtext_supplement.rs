//! 템플릿 생성 문서의 PrvText 보정 회귀 테스트 (#2387).
//!
//! `serialize_hwp` 은 `doc.preview` 를 파싱 원본 그대로 실어 낸다(원본 보존 우선).
//! 내장 템플릿(blank2010)으로 만든 새 문서는 템플릿 placeholder 미리보기("\r\n")를
//! 그대로 물고 나가, 내용을 채워도 탐색기·한컴 미리보기에 빈 문서로 보인다.
//!
//! 수정: 원본 PrvText 가 없거나 공백/placeholder 일 때만 본문에서 새로 만든다.
//! 실문서의 원본 미리보기는 건드리지 않아 라운드트립 보존을 깨지 않는다.

use rhwp::document_core::DocumentCore;
use rhwp::serializer::cfb_writer::serialize_hwp;

fn preview_text(core: &DocumentCore) -> String {
    core.document()
        .preview
        .as_ref()
        .and_then(|p| p.text.as_ref())
        .cloned()
        .unwrap_or_default()
}

/// 템플릿으로 만든 문서를 직렬화하면 PrvText 가 본문을 담아야 한다.
///
/// 보정 전에는 placeholder "\r\n"(2B)만 남아 미리보기가 빈 문서로 보였다.
#[test]
fn generated_document_preview_carries_body_text() {
    let mut core = DocumentCore::new_empty();
    core.create_blank_document_native().expect("blank 템플릿");
    core.insert_text_native(0, 0, 0, "2026년 상반기 사업 보고서")
        .expect("제목");

    let bytes = serialize_hwp(core.document()).expect("직렬화");
    let reparsed = DocumentCore::from_bytes(&bytes).expect("재파싱");

    let prv = preview_text(&reparsed);
    assert!(
        prv.contains("2026년 상반기 사업 보고서"),
        "PrvText 가 본문 제목을 담아야 한다 — 실측: {prv:?}"
    );
}

/// 이미 실재하는 PrvText 는 재직렬화해도 보존된다(원본 보존, 중복 생성 안 함).
#[test]
fn existing_preview_is_preserved_on_reserialize() {
    let mut core = DocumentCore::new_empty();
    core.create_blank_document_native().expect("blank 템플릿");
    core.insert_text_native(0, 0, 0, "제목 텍스트")
        .expect("제목");

    // 1차 직렬화 → PrvText 가 본문으로 보정됨
    let bytes1 = serialize_hwp(core.document()).expect("직렬화1");
    let doc1 = DocumentCore::from_bytes(&bytes1).expect("재파싱1");
    let prv1 = preview_text(&doc1);
    assert!(prv1.contains("제목 텍스트"), "1차 보정 실패: {prv1:?}");

    // 2차 직렬화 → 실재하는 PrvText 를 건드리지 않고 그대로 유지
    let bytes2 = serialize_hwp(doc1.document()).expect("직렬화2");
    let doc2 = DocumentCore::from_bytes(&bytes2).expect("재파싱2");
    let prv2 = preview_text(&doc2);

    assert_eq!(prv1, prv2, "실재 PrvText 는 재직렬화 시 보존되어야 한다");
}

// ── DoorWest 가림 사본 결함 D4: 본문을 고친 뒤 저장하면 예전 판 미리보기를
// 버리고 본문에서 다시 만든다. 번호는 합성 값(검증 숫자만 맞춘 가짜)이다. ──

use cfb::CompoundFile;
use std::io::{Cursor, Read};

use rhwp::model::document::{Preview, PreviewImage, PreviewImageFormat};

const OLD_NUMBER: &str = "900101-1234568";
const MASKED_NUMBER: &str = "900101-*******";

/// 합성 번호가 든 문서를 만든다.
fn numbered_core() -> DocumentCore {
    let mut core = DocumentCore::new_empty();
    core.create_blank_document_native().expect("blank 템플릿");
    core.insert_text_native(0, 0, 0, "보호자 주민등록번호: 900101-1234568")
        .expect("번호 줄");
    core
}

/// HWP 바이트에서 /PrvText 스트림을 UTF-16LE 로 풀어 돌려준다. 없으면 None.
fn prv_text_stream(hwp: &[u8]) -> Option<String> {
    let mut cfb = CompoundFile::open(Cursor::new(hwp)).ok()?;
    let mut stream = cfb.open_stream("/PrvText").ok()?;
    let mut buf = Vec::new();
    stream.read_to_end(&mut buf).ok()?;
    let units: Vec<u16> = buf
        .chunks_exact(2)
        .map(|c| u16::from_le_bytes([c[0], c[1]]))
        .collect();
    Some(String::from_utf16_lossy(&units))
}

/// CFB 안에 스트림이 있는지.
fn has_stream(hwp: &[u8], path: &str) -> bool {
    CompoundFile::open(Cursor::new(hwp))
        .ok()
        .and_then(|mut c| c.open_stream(path).ok().map(|_| ()))
        .is_some()
}

/// 본문을 고친 뒤 저장하면 /PrvText 스트림에 고치기 전 번호가 남지 않는다.
#[test]
fn stale_prvtext_is_rebuilt_after_body_edit() {
    let core = numbered_core();
    let bytes1 = serialize_hwp(core.document()).expect("직렬화1");
    let stale = prv_text_stream(&bytes1).expect("/PrvText 있어야 함");
    assert!(stale.contains(OLD_NUMBER), "1차 미리보기에 번호가 있어야 한다: {stale:?}");

    // 가림 사본 흐름: 다시 열어 번호를 가린 뒤 내보낸다.
    let mut masked = DocumentCore::from_bytes(&bytes1).expect("재파싱");
    let report: String = masked
        .replace_all_native(OLD_NUMBER, MASKED_NUMBER, true)
        .expect("치환");
    assert!(report.contains("\"count\":1"), "번호 1건이 가려져야 한다: {report}");
    let bytes2 = serialize_hwp(masked.document()).expect("직렬화2");

    let rebuilt = prv_text_stream(&bytes2).expect("가린 뒤에도 /PrvText 있어야 함");
    assert!(
        !rebuilt.contains(OLD_NUMBER),
        "예전 판 번호가 /PrvText 에 잔류하면 안 된다: {rebuilt:?}"
    );
    assert!(
        rebuilt.contains(MASKED_NUMBER),
        "다시 만든 미리보기는 가린 본문을 담아야 한다: {rebuilt:?}"
    );

    // 다시 열어도 번호가 보이지 않는다.
    let reopened = DocumentCore::from_bytes(&bytes2).expect("재파싱2");
    assert!(
        !preview_text(&reopened).contains(OLD_NUMBER),
        "재파싱 미리보기에 원문 번호가 없어야 한다"
    );
}

/// 본문을 안 고치면 /PrvText 바이트가 그대로다(라운드트립 보존).
#[test]
fn unchanged_doc_keeps_prvtext_bytes() {
    let core = numbered_core();
    let bytes1 = serialize_hwp(core.document()).expect("직렬화1");
    let doc1 = DocumentCore::from_bytes(&bytes1).expect("재파싱1");
    let bytes2 = serialize_hwp(doc1.document()).expect("직렬화2");
    assert_eq!(
        prv_text_stream(&bytes1),
        prv_text_stream(&bytes2),
        "본문을 안 고치면 /PrvText 가 바이트까지 같아야 한다"
    );
}

/// 미리보기 그림 지우기: /PrvImage 가 사라지고 글자 보정 규칙은 그대로다.
#[test]
fn clear_preview_image_drops_image_stream() {
    let mut core = numbered_core();
    core.document_mut().preview = Some(Preview {
        image: Some(PreviewImage {
            format: PreviewImageFormat::Png,
            data: rhwp::serializer::hwpx::static_assets::PRV_IMAGE_PNG.to_vec(),
        }),
        text: Some("보호자 주민등록번호: 900101-1234568".to_string()),
    });
    let bytes1 = serialize_hwp(core.document()).expect("직렬화1");
    assert!(has_stream(&bytes1, "/PrvImage"), "그림이 있으면 /PrvImage 가 있어야 한다");

    // 가림 흐름: 번호를 가리고 그림을 비운 뒤 내보낸다.
    let mut masked = DocumentCore::from_bytes(&bytes1).expect("재파싱");
    masked
        .replace_all_native(OLD_NUMBER, MASKED_NUMBER, true)
        .expect("치환");
    masked.document_mut().clear_preview_image();
    let bytes2 = serialize_hwp(masked.document()).expect("직렬화2");

    assert!(!has_stream(&bytes2, "/PrvImage"), "가린 사본에 /PrvImage 가 없어야 한다");
    let rebuilt = prv_text_stream(&bytes2).expect("가린 뒤에도 /PrvText 있어야 함");
    assert!(
        !rebuilt.contains(OLD_NUMBER) && rebuilt.contains(MASKED_NUMBER),
        "글자 미리보기는 가린 본문으로 다시 만들어져야 한다: {rebuilt:?}"
    );
}

/// HWPX: 보조 엔트리 미리보기가 예전 판 잔재면 본문에서 다시 만든다.
#[test]
fn hwpx_stale_preview_txt_is_rebuilt() {
    let core = numbered_core();
    let hwpx = rhwp::serializer::hwpx::serialize_hwpx(core.document()).expect("HWPX 직렬화1");

    // 한컴식 수신 파일 모양: 미리보기 칸에 원문 번호가 든 본문 발췌를 넣는다.
    let stale_preview =
        "환급 신청서 (합성 시험 문서)\r\n보호자 주민등록번호: 900101-1234568\r\n".to_string();
    let doctored = rewrite_hwpx_preview_txt(&hwpx, stale_preview.as_bytes());
    let probe = &stale_preview.as_bytes()[..20];
    assert!(
        doctored.windows(probe.len()).any(|w| w == probe),
        "주입 확인"
    );

    // 가림 사본 흐름: 다시 열어 번호를 가린 뒤 HWPX 로 내보낸다.
    let mut masked = DocumentCore::from_bytes(&doctored).expect("HWPX 재파싱");
    masked
        .replace_all_native(OLD_NUMBER, MASKED_NUMBER, true)
        .expect("치환");
    let out = rhwp::serializer::hwpx::serialize_hwpx(masked.document()).expect("HWPX 직렬화2");

    let preview = read_hwpx_preview_txt(&out).expect("Preview/PrvText.txt 있어야 함");
    assert!(
        !preview.contains(OLD_NUMBER),
        "예전 판 번호가 Preview/PrvText.txt 에 잔류하면 안 된다: {preview:?}"
    );
    assert!(
        preview.contains(MASKED_NUMBER),
        "다시 만든 미리보기는 가린 본문을 담아야 한다: {preview:?}"
    );
}

/// HWPX 바이트에서 지정 엔트리만 갈아끼운 사본을 돌려준다(합성 주입용).
fn rewrite_hwpx_preview_txt(hwpx: &[u8], preview: &[u8]) -> Vec<u8> {
    let mut archive = zip::ZipArchive::new(Cursor::new(hwpx)).expect("HWPX 열기");
    let mut entries: Vec<(String, Vec<u8>)> = Vec::new();
    for i in 0..archive.len() {
        let mut entry = archive.by_index(i).expect("엔트리");
        let name = entry.name().expect("ZIP 엔트리 이름").to_string();
        let mut bytes = Vec::new();
        entry.read_to_end(&mut bytes).expect("읽기");
        if name == "Preview/PrvText.txt" {
            bytes = preview.to_vec();
        }
        entries.push((name, bytes));
    }
    drop(archive);
    let mut out = Cursor::new(Vec::new());
    let mut writer = zip::ZipWriter::new(&mut out);
    for (name, bytes) in entries {
        writer
            .start_file::<_, ()>(name, zip::write::SimpleFileOptions::default())
            .expect("엔트리 쓰기");
        use std::io::Write;
        writer.write_all(&bytes).expect("내용 쓰기");
    }
    writer.finish().expect("ZIP 닫기");
    out.into_inner()
}

/// HWPX 바이트에서 Preview/PrvText.txt 를 읽는다.
fn read_hwpx_preview_txt(hwpx: &[u8]) -> Option<String> {
    let mut archive = zip::ZipArchive::new(Cursor::new(hwpx)).ok()?;
    let mut entry = archive.by_name("Preview/PrvText.txt").ok()?;
    let mut bytes = Vec::new();
    entry.read_to_end(&mut bytes).ok()?;
    String::from_utf8(bytes).ok()
}
