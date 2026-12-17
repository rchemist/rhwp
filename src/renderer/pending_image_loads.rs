//! 캔버스 렌더러가 디코드 전 이미지를 그리지 못했을 때 다시 그릴 시점을 정하는 대기 목록.
//! 브라우저 의존이 없어 네이티브 테스트로 검증한다.

use std::collections::HashSet;

/// 로드 대기 중인 이미지 키. 같은 키에 로드 핸들러를 한 번만 달고,
/// 로드가 끝난 키는 한 번만 알린다.
#[derive(Default)]
pub(crate) struct PendingLoads {
    keys: HashSet<u64>,
}

impl PendingLoads {
    /// 새로 대기 목록에 들어갔으면 true (핸들러를 달아야 한다).
    pub(crate) fn start(&mut self, key: u64) -> bool {
        self.keys.insert(key)
    }

    /// 대기 중이던 키였으면 true (재그리기를 알려야 한다).
    pub(crate) fn finish(&mut self, key: u64) -> bool {
        self.keys.remove(&key)
    }

    /// 캐시를 비울 때 같이 비운다.
    pub(crate) fn clear(&mut self) {
        self.keys.clear();
    }
}

#[cfg(test)]
mod tests {
    use super::PendingLoads;

    #[test]
    fn handler_is_attached_once_per_key() {
        let mut p = PendingLoads::default();
        assert!(p.start(7));
        assert!(!p.start(7));
        assert!(p.start(8));
    }

    #[test]
    fn finish_notifies_once() {
        let mut p = PendingLoads::default();
        p.start(7);
        assert!(p.finish(7));
        assert!(!p.finish(7));
        assert!(!p.finish(9));
    }

    #[test]
    fn key_can_be_watched_again_after_finish() {
        let mut p = PendingLoads::default();
        p.start(7);
        p.finish(7);
        assert!(p.start(7));
    }

    #[test]
    fn clear_drops_pending() {
        let mut p = PendingLoads::default();
        p.start(7);
        p.clear();
        assert!(!p.finish(7));
        assert!(p.start(7));
    }
}
