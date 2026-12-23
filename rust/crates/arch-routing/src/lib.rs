use arch_types::CanvasPoint;
use rstar::{RTree, RTreeObject, AABB};

#[derive(Debug, Clone)]
pub struct PolySegmentEntry {
    pub edge_index: usize,
    pub p0: CanvasPoint,
    pub p1: CanvasPoint,
}

impl RTreeObject for PolySegmentEntry {
    type Envelope = AABB<[f64; 2]>;

    fn envelope(&self) -> Self::Envelope {
        AABB::from_corners(
            [self.p0.x.min(self.p1.x), self.p0.y.min(self.p1.y)],
            [self.p0.x.max(self.p1.x), self.p0.y.max(self.p1.y)],
        )
    }
}

fn orient(a: &CanvasPoint, b: &CanvasPoint, c: &CanvasPoint) -> f64 {
    (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)
}

pub fn segments_cross_properly(
    a0: &CanvasPoint,
    a1: &CanvasPoint,
    b0: &CanvasPoint,
    b1: &CanvasPoint,
) -> bool {
    let o1 = orient(a0, a1, b0);
    let o2 = orient(a0, a1, b1);
    let o3 = orient(b0, b1, a0);
    let o4 = orient(b0, b1, a1);
    let eps = 1e-6;
    ((o1 > eps && o2 < -eps) || (o1 < -eps && o2 > eps))
        && ((o3 > eps && o4 < -eps) || (o3 < -eps && o4 > eps))
}

/// Counts proper polyline crossing pairs using R-Tree spatial indexing (`rstar`).
pub fn count_polyline_crossings(polylines: &[Vec<CanvasPoint>]) -> usize {
    let mut entries = Vec::new();
    for (edge_index, pts) in polylines.iter().enumerate() {
        for win in pts.windows(2) {
            entries.push(PolySegmentEntry {
                edge_index,
                p0: win[0].clone(),
                p1: win[1].clone(),
            });
        }
    }

    let tree = RTree::bulk_load(entries.clone());
    let mut crossings = 0usize;
    for entry in &entries {
        let env = entry.envelope();
        for cand in tree.locate_in_envelope_intersecting(&env) {
            if cand.edge_index <= entry.edge_index {
                continue;
            }
            if segments_cross_properly(&entry.p0, &entry.p1, &cand.p0, &cand.p1) {
                crossings += 1;
            }
        }
    }
    crossings
}
