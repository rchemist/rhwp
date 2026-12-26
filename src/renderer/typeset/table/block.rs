//! 블록 표의 통째 배치·분할 준비·이어받기 호출 경로.

use crate::renderer::hwpunit_to_px;
use crate::renderer::pagination::PageItem;
use crate::renderer::stored_float_anchor::stored_single_cell_first_frame_height_hu;
use crate::renderer::typeset::{
    is_para_topbottom_float, is_synthetic_line_seg, para_has_visible_text,
};
use crate::renderer::typeset::{
    table, BlockTableContinuationContext, ComposedParagraph, FormattedParagraph, FormattedTable,
    MeasuredTable, Paragraph, ResolvedStyleSet, TypesetEngine, TypesetState,
};

use host_placement::HostPlacementConstraint;

mod computed_host_frame;
mod deferred_float;
mod entry;
pub(in crate::renderer::typeset) mod host_placement;
mod prepare;
mod split_host;
mod unrestricted_float;
mod whole_fit;

#[derive(Clone, Copy)]
struct BlockTableInput<'a> {
    para_idx: usize,
    ctrl_idx: usize,
    para: &'a Paragraph,
    table: &'a crate::model::table::Table,
    ft: &'a FormattedTable,
    fmt: &'a FormattedParagraph,
    mt: Option<&'a MeasuredTable>,
    styles: &'a ResolvedStyleSet,
    para_start_height: f64,
    budget_para_start_height: f64,
    is_first_placed: bool,
    is_last_placed: bool,
    paragraphs_all: &'a [Paragraph],
    composed_all: &'a [ComposedParagraph],
}

/// 통째 배치 시도 뒤 분할 준비로 넘기는 값과 저장 프레임의 소유 단 식별자.
struct SplitTableEntry<'a> {
    computed_host_tail: Option<crate::renderer::typeset::paragraph::metrics::FormattedHostTail>,
    total_footnote: f64,
    next_starts_new_page: bool,
    next_rewinds_after_table: bool,
    host_spacing_total: f64,
    table_total: f64,
    stored_ordinary_rowbreak_rewind_uses_actual_footnote_boundary: bool,
    available: f64,
    declared_object_total: f64,
    native_hwp5_internal_reset_rewind_needs_anchor_resync: bool,
    placement_para_start_height: f64,
    source_host_origin: Option<f64>,
    source_anchor_splits_here: bool,
    stored_rewinding_rowbreak_uses_painted_row_footprint: bool,
    closed_source_frame_placement:
        Option<crate::renderer::float_placement::ParagraphFloatPlacement>,
    closed_source_frame_key: (usize, u16, u64),
    unconstrained_host_placement: Option<crate::renderer::float_placement::ParagraphFloatPlacement>,
    constrain_host_placement: HostPlacementConstraint<'a>,
    mt: &'a MeasuredTable,
    row_geometry_table: &'a crate::model::table::Table,
    declared_table_height: f64,
    stored_completed_row_frames: Option<crate::renderer::float_placement::StoredRowFrames>,
}

impl TypesetEngine {
    #[allow(clippy::too_many_arguments)]
    pub(in crate::renderer::typeset) fn typeset_block_table(
        &self,
        st: &mut TypesetState,
        para_idx: usize,
        ctrl_idx: usize,
        para: &Paragraph,
        table: &crate::model::table::Table,
        ft: &FormattedTable,
        fmt: &FormattedParagraph,
        mt: Option<&MeasuredTable>,
        styles: &ResolvedStyleSet,
        para_start_height: f64,
        budget_para_start_height: f64,
        is_first_placed: bool,
        is_last_placed: bool,
        paragraphs_all: &[Paragraph],
        composed_all: &[ComposedParagraph],
        allow_viewport_slice: bool,
    ) {
        #[cfg(not(target_arch = "wasm32"))]
        let issue2424_profile_enabled =
            std::env::var("RHWP_2424_PROFILE").is_ok_and(|value| !value.is_empty() && value != "0");
        #[cfg(target_arch = "wasm32")]
        let issue2424_profile_enabled = false;
        let issue2424_started = issue2424_profile_enabled.then(std::time::Instant::now);
        let issue2424_pages_before = st.pages.len();

        use super::super::section::table_slice::TableCall;
        let mut call = self.table_call.borrow_mut();
        if allow_viewport_slice
            && matches!(&*call, Some(TableCall::Rejoin(p, c, _)) if (*p, *c) == (para_idx, ctrl_idx))
        {
            if let Some(TableCall::Rejoin(_, _, completed)) = call.take() {
                *st = *completed;
                if ft.strict_following_plain_text_fit && is_last_placed {
                    st.require_strict_following_text_fit();
                }
            }
            return;
        }
        let suspend = allow_viewport_slice
            && matches!(&*call, Some(TableCall::Capture(p, c)) if (*p, *c) == (para_idx, ctrl_idx));
        drop(call);
        let paused = self.typeset_block_table_inner(
            st,
            para_idx,
            ctrl_idx,
            para,
            table,
            ft,
            fmt,
            mt,
            styles,
            para_start_height,
            budget_para_start_height,
            is_first_placed,
            is_last_placed,
            paragraphs_all,
            composed_all,
            suspend,
        );
        if let Some(block) = paused {
            *self.table_call.borrow_mut() = Some(TableCall::Suspended(Box::new(block)));
            return;
        }
        self.append_stored_empty_tail_box(st, para_idx, ctrl_idx, para, table, paragraphs_all);

        if let Some(started) = issue2424_started {
            eprintln!(
                "RHWP_2424_BLOCK_TABLE_PROFILE section={} para={} control={} rows={} elapsed_ms={:.3} pages_added={}",
                st.section_index,
                para_idx,
                ctrl_idx,
                table.row_count,
                started.elapsed().as_secs_f64() * 1000.0,
                st.pages.len().saturating_sub(issue2424_pages_before),
            );
        }
    }

    /// 1×1 RowBreak 표의 저장 개체 높이가 첫 조각이고, 다음 문단의 저장 위치가
    /// `셀 높이 - 개체 높이 + 바깥 위아래 여백` 인 새 쪽이면, 내용이 첫 조각에서
    /// 끝났어도 한/글은 남은 높이의 빈 칸 상자를 다음 쪽 머리에 그린다.
    /// HWP5 저장 배치는 분할 경로가 같은 잔여를 이미 소유한다.
    fn append_stored_empty_tail_box(
        &self,
        st: &mut TypesetState,
        para_idx: usize,
        ctrl_idx: usize,
        para: &Paragraph,
        table: &crate::model::table::Table,
        paragraphs_all: &[Paragraph],
    ) {
        let placed_whole = matches!(
            st.current_items.last(),
            Some(PageItem::Table { para_index, control_index })
                if *para_index == para_idx && *control_index == ctrl_idx
        );
        if !placed_whole
            || st.col_count != 1
            || !st.profile.hwpx_stored_layout()
            || st.profile.hwp5_stored_pagination_layout()
            || st.profile.session_edited()
            || self.render_normalization.table_text_reflowed(table)
            || stored_single_cell_first_frame_height_hu(
                para,
                paragraphs_all.get(para_idx + 1),
                table,
            )
            .is_none()
        {
            return;
        }
        let cell = &table.cells[0];
        let tail = hwpunit_to_px((cell.height - table.common.height) as i32, self.dpi);
        let margins = hwpunit_to_px(
            i32::from(table.outer_margin_top) + i32::from(table.outer_margin_bottom),
            self.dpi,
        );
        // 첫 조각이 셀의 모든 저장 줄을 소비했으므로 이어받는 상자에는 내용이 없다.
        let consumed: usize = cell.paragraphs.iter().map(|p| p.line_segs.len()).sum();
        st.advance_column_or_new_page();
        st.append_item(PageItem::PartialTable {
            para_index: para_idx,
            control_index: ctrl_idx,
            start_row: 0,
            end_row: 1,
            is_continuation: true,
            start_cut: vec![consumed],
            end_cut: Vec::new(),
            is_block_split: false,
            start_cut_is_block: false,
            row_cursor_is_nested: false,
            end_row_height_override: None,
            start_row_height_override: Some(tail),
            remaining_child_row: None,
            straddle_row_relief: Vec::new(),
            straddle_page_bands: Vec::new(),
            fragment_row_heights: None,
            fragment_block_frames: Vec::new(),
            nested_row_trims: None,
            end_row_owns_stored_frame: false,
        });
        st.advance_flow_by(tail + margins);
    }

    #[allow(clippy::too_many_arguments)]
    pub(in crate::renderer::typeset) fn typeset_block_table_inner(
        &self,
        st: &mut TypesetState,
        para_idx: usize,
        ctrl_idx: usize,
        para: &Paragraph,
        table: &crate::model::table::Table,
        ft: &FormattedTable,
        fmt: &FormattedParagraph,
        mt: Option<&MeasuredTable>,
        styles: &ResolvedStyleSet,
        para_start_height: f64,
        // [Task #1860] 예산 전용 참 para_start(문단의 참 시작 흐름 높이). 대부분
        // para_start_height 와 같으나, 지연 co-anchored 배치에선 para_start_height 가
        // 라이브 current_height(선행 캡션 반영)라 out-of-flow float 예산이 이중차감된다.
        // 렌더 위치는 para_start_height, 빈-host float 예산만 이 값을 쓴다.
        budget_para_start_height: f64,
        is_first_placed: bool,
        is_last_placed: bool,
        // [Task #1753] 지연 이월 직전 후속 문단 prefill 용 전체 슬라이스.
        paragraphs_all: &[Paragraph],
        composed_all: &[ComposedParagraph],
        suspend_before_drain: bool,
    ) -> Option<BlockTableContinuationContext> {
        // 저장 배치가 없는 나눔 안 함 표는 남은 자리에 안 들어가면 한/글처럼 다음 쪽(단)으로 간다.
        let (para_start_height, budget_para_start_height) =
            if unstored_unsplittable_table_moves(st, para, table, ft) {
                st.advance_column_or_new_page();
                (st.current_height, st.current_height)
            } else {
                (para_start_height, budget_para_start_height)
            };
        let input = BlockTableInput {
            para_idx,
            ctrl_idx,
            para,
            table,
            ft,
            fmt,
            mt,
            styles,
            para_start_height,
            budget_para_start_height,
            is_first_placed,
            is_last_placed,
            paragraphs_all,
            composed_all,
        };
        let entry = self.prepare_block_table_entry(st, input)?;
        let (mut context, source) = self.prepare_block_table_continuation(st, input, entry);
        if context.flow_state.take_block_table_restart(para_idx) {
            *st = context.into_flow_state();
            // [#8652] 호스트와 표를 다음 쪽에서 처음부터 다시 준비한다.
            let start = st.current_height;
            return self.typeset_block_table_inner(
                st,
                para_idx,
                ctrl_idx,
                para,
                table,
                ft,
                fmt,
                mt,
                styles,
                start,
                start,
                is_first_placed,
                is_last_placed,
                paragraphs_all,
                composed_all,
                suspend_before_drain,
            );
        }
        if suspend_before_drain {
            return Some(context);
        }
        self.drain_block_table_continuation(st, context, source);
        if ft.strict_following_plain_text_fit && is_last_placed {
            st.require_strict_following_text_fit();
        }
        None
    }
}

/// 쪽 나눔이 `None` 인 자리차지 표가 지금 쪽의 남은 자리를 넘고, 새 쪽에는 들어가는가.
/// 한/글이 저장한 줄 배치가 있는 문서는 그 배치가 정본이라 여기서 옮기지 않는다
/// (편집했거나 저장 줄이 없는 문서만 해당한다). 글이 있는 호스트는 글줄 소유가 달라 제외한다.
fn unstored_unsplittable_table_moves(
    st: &TypesetState,
    para: &Paragraph,
    table: &crate::model::table::Table,
    ft: &FormattedTable,
) -> bool {
    let unstored = st.profile.session_edited()
        || para.line_segs.is_empty()
        || para.line_segs.iter().any(is_synthetic_line_seg);
    unstored
        && !st.current_items.is_empty()
        && !table.common.treat_as_char
        && is_para_topbottom_float(&table.common)
        // 쪽 영역 제한을 켠 표는 기존 경로가 표만 넘기고 뒤 글로 남은 자리를 채운다.
        && !table.common.flow_with_text
        && table.layout_page_break() == crate::model::table::TablePageBreak::None
        && !para_has_visible_text(para)
        && ft.external_flow.is_none()
        && ft.effective_height <= st.base_available_height()
        && st.current_height + ft.host_spacing.before + ft.effective_height
            > st.available_height() + 0.5
}
