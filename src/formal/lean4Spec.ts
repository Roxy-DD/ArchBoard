export const LEAN4_FORMAL_SPEC = `-- InfoFlowCompleteSpec.lean
-- 信息流架构工具·完整数学规格与可执行核对模型（纯 Lean 4 核心库，无 Mathlib，无 sorry）

namespace InfoFlowSpec

abbrev NodeId  := String
abbrev SegId   := String
abbrev Color   := String
abbrev GroupId := String

inductive Role where
  | source
  | compute
  | sink
  deriving DecidableEq, Repr

structure Node where
  id   : NodeId
  role : Role
  deriving DecidableEq, Repr

structure Edge where
  id                   : String
  src                  : NodeId
  dst                  : NodeId
  isFeedback           : Bool
  blocked              : List SegId
  allowed              : List SegId
  isAbstractDomainFlow : Bool
  deriving DecidableEq, Repr

structure Seg where
  id     : SegId
  origin : NodeId
  color  : Color
  len    : Nat
  deriving DecidableEq, Repr

structure Group where
  id       : GroupId
  parentId : Option GroupId
  nodeIds  : List NodeId
  deriving DecidableEq, Repr

structure Graph where
  nodes  : List Node
  edges  : List Edge
  segs   : List Seg
  groups : List Group
  deriving DecidableEq, Repr

def Graph.ids (g : Graph) : List NodeId :=
  g.nodes.map (·.id)

def Graph.groupIds (g : Graph) : List GroupId :=
  g.groups.map (·.id)

-- ============================================================
-- 1. 基础列表与布尔辅助引理（完全自足，无版本敏感引理）
-- ============================================================

theorem bool_and_iff (a b : Bool) :
    (a && b) = true ↔ a = true ∧ b = true := by
  cases a <;> cases b <;> decide

theorem bool_or_iff (a b : Bool) :
    (a || b) = true ↔ a = true ∨ b = true := by
  cases a <;> cases b <;> decide

theorem bool_eq_decide {b : Bool} {P : Prop} {inst : Decidable P}
    (h : b = true ↔ P) : b = @decide P inst := by
  cases b with
  | true =>
    have hp : P := h.mp rfl
    exact Eq.symm (@decide_eq_true P inst hp)
  | false =>
    have hnp : ¬ P := fun hp => Bool.noConfusion (h.mpr hp)
    exact Eq.symm (@decide_eq_false P inst hnp)

def memStr (x : String) : List String → Bool
  | [] => false
  | h :: t => if h = x then true else memStr x t

theorem memStr_iff (x : String) (xs : List String) :
    memStr x xs = true ↔ x ∈ xs := by
  induction xs with
  | nil => simp [memStr]
  | cons h t ih =>
    simp only [memStr]
    split
    · next heq => subst heq; simp
    · next hne =>
      rw [ih, List.mem_cons]
      exact ⟨fun ht => Or.inr ht, fun h => h.elim (fun he => absurd he.symm hne) id⟩

def allUniqueStr : List String → Bool
  | [] => true
  | h :: t => if memStr h t then false else allUniqueStr t

theorem allUniqueStr_iff_nodup (xs : List String) :
    allUniqueStr xs = true ↔ xs.Nodup := by
  induction xs with
  | nil => simp [allUniqueStr]
  | cons h t ih =>
    simp only [allUniqueStr]
    rw [List.nodup_cons]
    split
    · next hm =>
      have hin : h ∈ t := (memStr_iff h t).mp hm
      exact ⟨fun hf => Bool.noConfusion hf, fun ⟨hn, _⟩ => absurd hin hn⟩
    · next hnm =>
      have hnin : h ∉ t := fun hin => hnm ((memStr_iff h t).mpr hin)
      exact ⟨fun ht => ⟨hnin, ih.mp ht⟩, fun ⟨_, ht⟩ => ih.mpr ht⟩

def filterList {α : Type} (p : α → Bool) : List α → List α
  | [] => []
  | x :: xs => if p x then x :: filterList p xs else filterList p xs

theorem mem_filterList_iff {α : Type} (p : α → Bool) (xs : List α) (y : α) :
    y ∈ filterList p xs ↔ y ∈ xs ∧ p y = true := by
  induction xs with
  | nil => simp [filterList]
  | cons x xs ih =>
    simp only [filterList]
    split
    · next hx =>
      rw [List.mem_cons, List.mem_cons, ih]
      constructor
      · intro h
        rcases h with rfl | ⟨hmem, hpy⟩
        · exact ⟨Or.inl rfl, hx⟩
        · exact ⟨Or.inr hmem, hpy⟩
      · intro ⟨hmem, hpy⟩
        rcases hmem with rfl | hmem
        · exact Or.inl rfl
        · exact Or.inr ⟨hmem, hpy⟩
    · next hnx =>
      rw [List.mem_cons, ih]
      constructor
      · intro ⟨hmem, hpy⟩
        exact ⟨Or.inr hmem, hpy⟩
      · intro ⟨hmem, hpy⟩
        rcases hmem with rfl | hmem
        · exact absurd hpy hnx
        · exact ⟨hmem, hpy⟩

def allEdges (edges : List Edge) (p : Edge → Bool) : Bool :=
  match edges with
  | [] => true
  | e :: rest => p e && allEdges rest p

theorem allEdges_iff (edges : List Edge) (p : Edge → Bool) :
    allEdges edges p = true ↔ ∀ e ∈ edges, p e = true := by
  induction edges with
  | nil => simp [allEdges]
  | cons e rest ih =>
    simp only [allEdges]
    rw [bool_and_iff, ih]
    constructor
    · intro ⟨he, hrest⟩ e' hm
      rcases List.mem_cons.mp hm with rfl | hr
      · exact he
      · exact hrest e' hr
    · intro hall
      exact ⟨hall e (List.mem_cons.mpr (Or.inl rfl)),
             fun e' hr => hall e' (List.mem_cons.mpr (Or.inr hr))⟩

def removeStr (x : NodeId) : List NodeId → List NodeId
  | [] => []
  | h :: t => if h = x then removeStr x t else h :: removeStr x t

theorem mem_removeStr (x y : NodeId) (xs : List NodeId) :
    y ∈ removeStr x xs ↔ y ∈ xs ∧ y ≠ x := by
  induction xs with
  | nil => simp [removeStr]
  | cons h t ih =>
    simp only [removeStr]
    split
    · next heq =>
      subst heq
      rw [ih, List.mem_cons]
      exact ⟨fun ⟨ht, hne⟩ => ⟨Or.inr ht, hne⟩,
             fun ⟨hm, hne⟩ => ⟨hm.elim (fun hy => absurd hy hne) id, hne⟩⟩
    · next hne =>
      rw [List.mem_cons, ih, List.mem_cons]
      constructor
      · intro h
        rcases h with rfl | ⟨ht, hne'⟩
        · exact ⟨Or.inl rfl, hne⟩
        · exact ⟨Or.inr ht, hne'⟩
      · intro ⟨hm, hne'⟩
        rcases hm with rfl | ht
        · exact Or.inl rfl
        · exact Or.inr ⟨ht, hne'⟩

theorem length_removeStr_lt (x : NodeId) (xs : List NodeId) (hx : x ∈ xs) :
    (removeStr x xs).length < xs.length := by
  induction xs with
  | nil => cases hx
  | cons h t ih =>
    simp only [removeStr]
    split
    · next heq =>
      have hle : (removeStr x t).length ≤ t.length := by
        clear heq hx ih
        induction t with
        | nil => simp [removeStr]
        | cons a l ihl =>
          simp only [removeStr]
          split
          · exact Nat.le_trans ihl (Nat.le_succ _)
          · simp only [List.length_cons]; exact Nat.succ_le_succ ihl
      simp only [List.length_cons]
      omega
    · next hne =>
      have hxt : x ∈ t := by
        rcases List.mem_cons.mp hx with rfl | ht
        · exact absurd rfl hne
        · exact ht
      have hlt := ih hxt
      simp only [List.length_cons]
      omega

theorem nodup_length_le_of_subset (p : List NodeId) :
    p.Nodup → ∀ verts : List NodeId, (∀ x ∈ p, x ∈ verts) → p.length ≤ verts.length := by
  induction p with
  | nil => intro _ _ _; exact Nat.zero_le _
  | cons a t ih =>
    intro hnodup verts hsub
    rcases List.nodup_cons.mp hnodup with ⟨hnin, htnodup⟩
    have ha : a ∈ verts := hsub a (List.mem_cons.mpr (Or.inl rfl))
    have hsub_rem : ∀ y ∈ t, y ∈ removeStr a verts := by
      intro y hy
      refine (mem_removeStr a y verts).mpr ⟨hsub y (List.mem_cons.mpr (Or.inr hy)), ?_⟩
      intro heq
      subst heq
      exact hnin hy
    have htle := ih htnodup (removeStr a verts) hsub_rem
    have hlt := length_removeStr_lt a verts ha
    simp only [List.length_cons]
    omega

theorem listAll_iff {α : Type} (l : List α) (p : α → Bool) :
    l.all p = true ↔ ∀ x ∈ l, p x = true := by
  induction l with
  | nil => simp
  | cons x xs ih =>
    change (p x && xs.all p) = true ↔ _
    rw [bool_and_iff, ih]
    constructor
    · intro ⟨hx, hxs⟩ y hy
      rcases List.mem_cons.mp hy with rfl | hys
      · exact hx
      · exact hxs y hys
    · intro hall
      exact ⟨hall x (List.mem_cons.mpr (Or.inl rfl)),
             fun y hy => hall y (List.mem_cons.mpr (Or.inr hy))⟩

theorem listAny_iff {α : Type} (l : List α) (p : α → Bool) :
    l.any p = true ↔ ∃ x ∈ l, p x = true := by
  induction l with
  | nil => simp
  | cons x xs ih =>
    change (p x || xs.any p) = true ↔ _
    rw [bool_or_iff, ih]
    constructor
    · intro h
      rcases h with hx | ⟨y, hy, hpy⟩
      · exact ⟨x, List.mem_cons.mpr (Or.inl rfl), hx⟩
      · exact ⟨y, List.mem_cons.mpr (Or.inr hy), hpy⟩
    · intro ⟨y, hy, hpy⟩
      rcases List.mem_cons.mp hy with rfl | hys
      · exact Or.inl hpy
      · exact Or.inr ⟨y, hys, hpy⟩

theorem listIsEmpty_iff {α : Type} (l : List α) :
    l.isEmpty = true ↔ l = [] := by
  cases l <;> simp

theorem listFind_some {α : Type} (l : List α) (p : α → Bool) (x : α)
    (h : l.find? p = some x) : x ∈ l ∧ p x = true := by
  induction l with
  | nil => simp [List.find?] at h
  | cons a t ih =>
    unfold List.find? at h
    cases hpa : p a
    · rw [hpa] at h
      have ⟨hm, hp⟩ := ih h
      exact ⟨List.mem_cons.mpr (Or.inr hm), hp⟩
    · rw [hpa] at h
      injection h with ha
      subst ha
      exact ⟨List.mem_cons.mpr (Or.inl rfl), hpa⟩

-- ============================================================
-- 2. 核心语义函数（边属性、前向提取、过滤、节点查找）
-- ============================================================

def findFirstNode (nodes : List Node) (nid : NodeId) : Option Node :=
  match nodes with
  | [] => none
  | n :: rest => if n.id = nid then some n else findFirstNode rest nid

def nodeRole (g : Graph) (nid : NodeId) : Option Role :=
  match findFirstNode g.nodes nid with
  | some n => some n.role
  | none => none

theorem findFirstNode_of_mem {nodes : List Node} (hnodup : (nodes.map (·.id)).Nodup)
    {n : Node} (hm : n ∈ nodes) : findFirstNode nodes n.id = some n := by
  induction nodes with
  | nil => cases hm
  | cons x xs ih =>
    simp only [List.map_cons, List.nodup_cons] at hnodup
    rcases hnodup with ⟨hnin, hxs⟩
    unfold findFirstNode
    rcases List.mem_cons.mp hm with rfl | hmxs
    · simp
    · have hne : x.id ≠ n.id := by
        intro heq
        apply hnin
        rw [heq]
        exact List.mem_map.mpr ⟨n, hmxs, rfl⟩
      split
      · next heq => exact absurd heq hne
      · exact ih hxs hmxs

theorem nodeRole_of_mem (g : Graph) (hnodup : g.ids.Nodup)
    {n : Node} (hm : n ∈ g.nodes) : nodeRole g n.id = some n.role := by
  unfold nodeRole
  rw [findFirstNode_of_mem hnodup hm]

def isEdgeFeedback (e : Edge) : Bool :=
  e.isFeedback || decide (e.src = e.dst)

def isFwdEdge (g : Graph) (e : Edge) : Bool :=
  !isEdgeFeedback e && memStr e.src g.ids && memStr e.dst g.ids

def fwdEdges (g : Graph) : List Edge :=
  filterList (isFwdEdge g) g.edges

theorem fwdEdges_endpoints_in_ids (g : Graph) :
    ∀ e ∈ fwdEdges g, e.src ∈ g.ids ∧ e.dst ∈ g.ids := by
  intro e he
  have hfwd := ((mem_filterList_iff (isFwdEdge g) g.edges e).mp he).2
  unfold isFwdEdge at hfwd
  have h1 := (bool_and_iff _ _).mp hfwd
  have h2 := (bool_and_iff _ _).mp h1.1
  exact ⟨(memStr_iff e.src g.ids).mp h2.2, (memStr_iff e.dst g.ids).mp h1.2⟩

def edgeAllows (e : Edge) (sid : SegId) : Bool :=
  let notBlocked := if e.blocked.isEmpty then true else !memStr sid e.blocked
  let inAllowed := if e.allowed.isEmpty then true else memStr sid e.allowed
  notBlocked && inAllowed

def fwdEdgesForSeg (g : Graph) (sid : SegId) : List Edge :=
  filterList (fun e => edgeAllows e sid) (fwdEdges g)

theorem fwdEdgesForSeg_endpoints_in_ids (g : Graph) (sid : SegId) :
    ∀ e ∈ fwdEdgesForSeg g sid, e.src ∈ g.ids ∧ e.dst ∈ g.ids := by
  intro e he
  have hm := ((mem_filterList_iff (fun e => edgeAllows e sid) (fwdEdges g) e).mp he).1
  exact fwdEdges_endpoints_in_ids g e hm

-- ============================================================
-- 3. 视觉投影同态定理（正交无碰撞）
-- ============================================================

inductive StrokePattern where
  | solid
  | dashed
  deriving DecidableEq, Repr

inductive ParticleShape where
  | none
  | solid_bead
  | hollow_ring
  deriving DecidableEq, Repr

structure VisualEdgeProjection where
  isFeedback    : Bool
  strokePattern : StrokePattern
  particleShape : ParticleShape
  deriving DecidableEq, Repr

def projectVisualEdge (e : Edge) (isHighlighted isFlowTracing : Bool) : VisualEdgeProjection :=
  let fb := isEdgeFeedback e
  { isFeedback := fb
    strokePattern := if fb then .dashed else .solid
    particleShape :=
      if isHighlighted && isFlowTracing then
        (if fb then .hollow_ring else .solid_bead)
      else .none }

theorem visual_projection_never_collides
    (e₁ e₂ : Edge) (h₁ h₂ : Bool) :
    (let p₁ := projectVisualEdge e₁ h₁ true
     let p₂ := projectVisualEdge e₂ h₂ true
     (p₁.strokePattern, p₁.particleShape) = (p₂.strokePattern, p₂.particleShape)) →
    isEdgeFeedback e₁ = isEdgeFeedback e₂ ∧ h₁ = h₂ := by
  intro hp
  cases hf₁ : isEdgeFeedback e₁ <;> cases hf₂ : isEdgeFeedback e₂ <;>
    cases h₁ <;> cases h₂ <;>
    simp_all [projectVisualEdge]

-- ============================================================
-- 4. 图路径逻辑语义 & 可执行可达性等价桥定理
-- ============================================================

inductive FPath (edges : List Edge) : NodeId → NodeId → Prop where
  | single (e : Edge) (h : e ∈ edges) : FPath edges e.src e.dst
  | trans {a b c : NodeId} : FPath edges a b → FPath edges b c → FPath edges a c

def FwdAcyclic (edges : List Edge) : Prop :=
  ∀ n, ¬ FPath edges n n

abbrev Conn (edges : List Edge) (a b : NodeId) : Prop :=
  a = b ∨ FPath edges a b

theorem Conn.trans' {edges : List Edge} {a b c : NodeId}
    (h1 : Conn edges a b) (h2 : Conn edges b c) : Conn edges a c := by
  rcases h1 with rfl | h1
  · exact h2
  · rcases h2 with rfl | h2
    · exact Or.inr h1
    · exact Or.inr (FPath.trans h1 h2)

theorem FPath_first_step {edges : List Edge} {a c : NodeId}
    (hp : FPath edges a c) : ∃ e ∈ edges, e.src = a ∧ Conn edges e.dst c := by
  induction hp with
  | single e he => exact ⟨e, he, rfl, Or.inl rfl⟩
  | trans h1 h2 ih1 _ =>
    rcases ih1 with ⟨e, he, hsrc, hconn⟩
    exact ⟨e, he, hsrc, Conn.trans' hconn (Or.inr h2)⟩

inductive ReachFwd (edges : List Edge) (sid : SegId) : NodeId → NodeId → Prop where
  | refl (a : NodeId) : ReachFwd edges sid a a
  | step {a b c : NodeId} (e : Edge) (he : e ∈ edges) (ha : edgeAllows e sid = true)
      (hsrc : e.src = a) (hdst : e.dst = b) :
      ReachFwd edges sid b c → ReachFwd edges sid a c

theorem ReachFwd_iff_Conn_filtered (g : Graph) (sid : SegId) (a c : NodeId) :
    ReachFwd (fwdEdges g) sid a c ↔ Conn (fwdEdgesForSeg g sid) a c := by
  constructor
  · intro hr
    induction hr with
    | refl x => exact Or.inl rfl
    | @step u d z e he ha hsrc hdst _ ih =>
      have hef : e ∈ fwdEdgesForSeg g sid :=
        (mem_filterList_iff (fun x => edgeAllows x sid) (fwdEdges g) e).mpr ⟨he, ha⟩
      have hfp : FPath (fwdEdgesForSeg g sid) u d := by
        rw [← hsrc, ← hdst]
        exact FPath.single e hef
      exact Conn.trans' (Or.inr hfp) ih
  · intro hc
    rcases hc with rfl | hfp
    · exact ReachFwd.refl _
    · induction hfp with
      | single e hef =>
        have hm := (mem_filterList_iff (fun x => edgeAllows x sid) (fwdEdges g) e).mp hef
        exact ReachFwd.step e hm.1 hm.2 rfl rfl (ReachFwd.refl e.dst)
      | trans _ _ ih1 ih2 =>
        clear a c
        rename_i x y z _ _
        have transReach : ∀ {u v w : NodeId},
            ReachFwd (fwdEdges g) sid u v →
            ReachFwd (fwdEdges g) sid v w →
            ReachFwd (fwdEdges g) sid u w := by
          intro u v w h1 h2
          induction h1 with
          | refl _ => exact h2
          | step e' he' ha' hsrc' hdst' _ ih' =>
            exact ReachFwd.step e' he' ha' hsrc' hdst' (ih' h2)
        exact transReach ih1 ih2

-- 可执行 BFS/DFS 有界可达判定
def anyOutReach (edges : List Edge) (f : NodeId → Bool) (a : NodeId) : Bool :=
  match edges with
  | [] => false
  | e :: rest => (decide (e.src = a) && f e.dst) || anyOutReach rest f a

theorem anyOutReach_iff (edges : List Edge) (f : NodeId → Bool) (a : NodeId) :
    anyOutReach edges f a = true ↔ ∃ e ∈ edges, e.src = a ∧ f e.dst = true := by
  induction edges with
  | nil => simp [anyOutReach]
  | cons e rest ih =>
    simp only [anyOutReach, bool_or_iff, bool_and_iff, decide_eq_true_eq, ih]
    constructor
    · intro h
      rcases h with ⟨hsrc, hfd⟩ | ⟨e', he', hsrc', hfd'⟩
      · exact ⟨e, List.mem_cons.mpr (Or.inl rfl), hsrc, hfd⟩
      · exact ⟨e', List.mem_cons.mpr (Or.inr he'), hsrc', hfd'⟩
    · intro ⟨e', he', hsrc', hfd'⟩
      rcases List.mem_cons.mp he' with rfl | hrest
      · exact Or.inl ⟨hsrc', hfd'⟩
      · exact Or.inr ⟨e', hrest, hsrc', hfd'⟩

def canReachIn (edges : List Edge) : Nat → NodeId → NodeId → Bool
  | 0, a, c => decide (a = c)
  | fuel + 1, a, c => decide (a = c) || anyOutReach edges (fun d => canReachIn edges fuel d c) a

theorem canReachIn_refl (edges : List Edge) (fuel : Nat) (a : NodeId) :
    canReachIn edges fuel a a = true := by
  cases fuel with
  | zero => simp [canReachIn]
  | succ k => simp [canReachIn]

theorem canReachIn_succ (edges : List Edge) (k : Nat) (a c : NodeId) :
    canReachIn edges k a c = true → canReachIn edges (k + 1) a c = true := by
  revert a
  induction k with
  | zero =>
    intro a h
    simp only [canReachIn, decide_eq_true_eq] at h
    simp only [canReachIn, h, decide_true, Bool.true_or]
  | succ n ih =>
    intro a h
    simp only [canReachIn] at h ⊢
    rcases (bool_or_iff _ _).mp h with heq | hreach
    · exact (bool_or_iff _ _).mpr (Or.inl heq)
    · refine (bool_or_iff _ _).mpr (Or.inr ?_)
      rcases (anyOutReach_iff _ _ _).mp hreach with ⟨e, he, hsrc, hd⟩
      exact (anyOutReach_iff _ _ _).mpr ⟨e, he, hsrc, ih e.dst hd⟩

theorem canReachIn_mono (edges : List Edge) {k₁ k₂ : Nat} (hle : k₁ ≤ k₂) (a c : NodeId) :
    canReachIn edges k₁ a c = true → canReachIn edges k₂ a c = true := by
  induction hle with
  | refl => intro h; exact h
  | step _ ih => intro h; exact canReachIn_succ edges _ a c (ih h)

theorem canReachIn_sound (edges : List Edge) (fuel : Nat) (a c : NodeId) :
    canReachIn edges fuel a c = true → Conn edges a c := by
  revert a
  induction fuel with
  | zero =>
    intro a h
    simp only [canReachIn, decide_eq_true_eq] at h
    exact Or.inl h
  | succ n ih =>
    intro a h
    simp only [canReachIn, bool_or_iff, decide_eq_true_eq] at h
    rcases h with heq | hreach
    · exact Or.inl heq
    · rcases (anyOutReach_iff _ _ _).mp hreach with ⟨e, he, hsrc, hd⟩
      have hsub := ih e.dst hd
      have h1 : FPath edges a e.dst := by rw [← hsrc]; exact FPath.single e he
      exact Conn.trans' (Or.inr h1) hsub

-- 无重复节点简单路径（用于完备性抽壳 + 鸽巢长度界）
inductive Walk0 (edges : List Edge) : NodeId → NodeId → List NodeId → Prop where
  | nil (a : NodeId) : Walk0 edges a a []
  | cons {a d c : NodeId} {rest : List NodeId} (e : Edge) :
      e ∈ edges → e.src = a → e.dst = d → Walk0 edges d c rest → Walk0 edges a c (a :: rest)

theorem Walk0_append {edges : List Edge} {a b c : NodeId} {p₁ p₂ : List NodeId}
    (w1 : Walk0 edges a b p₁) (w2 : Walk0 edges b c p₂) :
    Walk0 edges a c (p₁ ++ p₂) := by
  induction w1 with
  | nil _ => exact w2
  | cons e he hsrc hdst _ ih =>
    simp only [List.cons_append]
    exact Walk0.cons e he hsrc hdst (ih w2)

theorem FPath_to_Walk0 {edges : List Edge} {a c : NodeId}
    (hp : FPath edges a c) : ∃ p, Walk0 edges a c p := by
  induction hp with
  | single e he =>
    exact ⟨[e.src], Walk0.cons e he rfl rfl (Walk0.nil e.dst)⟩
  | trans _ _ ih1 ih2 =>
    rcases ih1 with ⟨p1, w1⟩
    rcases ih2 with ⟨p2, w2⟩
    exact ⟨p1 ++ p2, Walk0_append w1 w2⟩

inductive SimpleWalk (edges : List Edge) : NodeId → NodeId → List NodeId → Prop where
  | nil (a : NodeId) : SimpleWalk edges a a []
  | cons {a d c : NodeId} {rest : List NodeId} (e : Edge) :
      e ∈ edges → e.src = a → e.dst = d → a ∉ rest →
      SimpleWalk edges d c rest → SimpleWalk edges a c (a :: rest)

theorem SimpleWalk_suffix_of_mem {edges : List Edge} {d c : NodeId} {q : List NodeId}
    (hw : SimpleWalk edges d c q) :
    ∀ {a : NodeId}, a ∈ q → ∃ q', SimpleWalk edges a c q' := by
  induction hw with
  | nil _ => intro _ ha; cases ha
  | @cons u v z rest e he hsrc hdst hnin hwrest ih =>
    intro a ha
    rcases List.mem_cons.mp ha with rfl | hrest
    · exact ⟨a :: rest, SimpleWalk.cons e he hsrc hdst hnin hwrest⟩
    · exact ih hrest

theorem Walk0_to_SimpleWalk {edges : List Edge} {a c : NodeId} {p : List NodeId}
    (hw : Walk0 edges a c p) : ∃ q, SimpleWalk edges a c q := by
  induction hw with
  | nil x => exact ⟨[], SimpleWalk.nil x⟩
  | @cons u v z rest e he hsrc hdst _ ih =>
    rcases ih with ⟨q, hq⟩
    by_cases hu : u ∈ q
    · exact SimpleWalk_suffix_of_mem hq hu
    · exact ⟨u :: q, SimpleWalk.cons e he hsrc hdst hu hq⟩

theorem SimpleWalk_nodup_and_subset {edges : List Edge} {verts : List NodeId}
    (hin : ∀ e ∈ edges, e.src ∈ verts ∧ e.dst ∈ verts)
    {a c : NodeId} {q : List NodeId} (hw : SimpleWalk edges a c q) :
    q.Nodup ∧ (∀ x ∈ q, x ∈ verts) := by
  induction hw with
  | nil _ => exact ⟨List.nodup_nil, fun _ h => by cases h⟩
  | @cons u v z rest e he hsrc _ hnin _ ih =>
    refine ⟨(List.nodup_cons).mpr ⟨hnin, ih.1⟩, ?_⟩
    intro x hx
    rcases List.mem_cons.mp hx with rfl | hrest
    · rw [← hsrc]
      exact (hin e he).1
    · exact ih.2 x hrest

theorem canReachIn_of_simpleWalk (edges : List Edge) {a c : NodeId} {p : List NodeId}
    (hw : SimpleWalk edges a c p) :
    canReachIn edges p.length a c = true := by
  induction hw with
  | nil x => simp [canReachIn]
  | @cons u d z rest e he hsrc hdst _ _ ih =>
    simp only [List.length_cons, canReachIn]
    have hstep : anyOutReach edges (fun x => canReachIn edges rest.length x z) u = true := by
      refine (anyOutReach_iff edges (fun x => canReachIn edges rest.length x z) u).mpr ?_
      refine ⟨e, he, hsrc, ?_⟩
      rw [hdst]
      exact ih
    rw [hstep, Bool.or_true]

theorem canReachIn_complete (edges : List Edge) (verts : List NodeId)
    (hin : ∀ e ∈ edges, e.src ∈ verts ∧ e.dst ∈ verts)
    (a c : NodeId) (hp : FPath edges a c) :
    canReachIn edges verts.length a c = true := by
  rcases FPath_to_Walk0 hp with ⟨p0, hw0⟩
  rcases Walk0_to_SimpleWalk hw0 with ⟨q, hq⟩
  have hns := SimpleWalk_nodup_and_subset hin hq
  have hle : q.length ≤ verts.length := nodup_length_le_of_subset q hns.1 verts hns.2
  exact canReachIn_mono edges hle a c (canReachIn_of_simpleWalk edges hq)

theorem canReachIn_iff (edges : List Edge) (verts : List NodeId)
    (hin : ∀ e ∈ edges, e.src ∈ verts ∧ e.dst ∈ verts)
    (a c : NodeId) :
    canReachIn edges verts.length a c = true ↔ Conn edges a c := by
  constructor
  · exact canReachIn_sound edges verts.length a c
  · intro hc
    rcases hc with rfl | hfp
    · exact canReachIn_refl edges verts.length a
    · exact canReachIn_complete edges verts hin a c hfp

def reachFwdBool (g : Graph) (sid : SegId) (a c : NodeId) : Bool :=
  canReachIn (fwdEdgesForSeg g sid) g.ids.length a c

theorem reachFwdBool_iff_reachFwd (g : Graph) (sid : SegId) (a c : NodeId) :
    reachFwdBool g sid a c = true ↔ ReachFwd (fwdEdges g) sid a c := by
  unfold reachFwdBool
  rw [canReachIn_iff (fwdEdgesForSeg g sid) g.ids (fwdEdgesForSeg_endpoints_in_ids g sid) a c]
  exact (ReachFwd_iff_Conn_filtered g sid a c).symm

-- ============================================================
-- 5. 连线判环可执行操作 & 无环保持定理
-- ============================================================

def mkConnectEdge (isCycle : Bool) (g : Graph) (edgeId : String) (src dst : NodeId) : Edge :=
  let srcIsSink :=
    match findFirstNode g.nodes src with
    | some nd => decide (nd.role = .sink)
    | none => false
  let isDom :=
    g.groups.any (fun grp => decide (grp.id = src)) ||
    g.groups.any (fun grp => decide (grp.id = dst))
  { id := edgeId
    src := src
    dst := dst
    isFeedback := isCycle || srcIsSink || decide (src = dst)
    blocked := []
    allowed := []
    isAbstractDomainFlow := isDom }

def connectEdgeExec (g : Graph) (edgeId : String) (src dst : NodeId) : Graph :=
  let dup := g.edges.any (fun e => decide (e.src = src ∧ e.dst = dst))
  if dup then g
  else
    let isCycle := decide (src = dst) || canReachIn (fwdEdges g) g.ids.length dst src
    let newEdge := mkConnectEdge isCycle g edgeId src dst
    { g with edges := newEdge :: g.edges }

theorem connect_fwd_iff_exec (g : Graph) (src dst : NodeId) :
    (decide (src = dst) || canReachIn (fwdEdges g) g.ids.length dst src) = true ↔
    Conn (fwdEdges g) dst src := by
  rw [bool_or_iff, decide_eq_true_eq,
      canReachIn_iff (fwdEdges g) g.ids (fwdEdges_endpoints_in_ids g) dst src]
  constructor
  · intro h
    rcases h with heq | hconn
    · exact Or.inl heq.symm
    · exact hconn
  · intro hconn
    rcases hconn with heq | hfp
    · exact Or.inl heq.symm
    · exact Or.inr (Or.inr hfp)

theorem FPath_cons_cases {edges : List Edge} {newE : Edge} {a b : NodeId}
    (hp : FPath (newE :: edges) a b) :
    FPath edges a b ∨ (Conn edges a newE.src ∧ Conn edges newE.dst b) := by
  induction hp with
  | single e he =>
    rcases List.mem_cons.mp he with rfl | he'
    · exact Or.inr ⟨Or.inl rfl, Or.inl rfl⟩
    · exact Or.inl (FPath.single e he')
  | trans _ _ ih1 ih2 =>
    rcases ih1 with h1 | ⟨h1a, h1b⟩ <;> rcases ih2 with h2 | ⟨h2a, h2b⟩
    · exact Or.inl (FPath.trans h1 h2)
    · exact Or.inr ⟨Conn.trans' (Or.inr h1) h2a, h2b⟩
    · exact Or.inr ⟨h1a, Conn.trans' h1b (Or.inr h2)⟩
    · exact Or.inr ⟨h1a, h2b⟩

theorem connectEdgeExec_preserves_acyclic (g : Graph) (edgeId : String) (src dst : NodeId)
    (hac : FwdAcyclic (fwdEdges g)) :
    FwdAcyclic (fwdEdges (connectEdgeExec g edgeId src dst)) := by
  unfold connectEdgeExec
  dsimp only
  split
  · exact hac
  · by_cases hfwd :
        isFwdEdge
          { g with edges := mkConnectEdge (decide (src = dst) || canReachIn (fwdEdges g) g.ids.length dst src) g edgeId src dst :: g.edges }
          (mkConnectEdge (decide (src = dst) || canReachIn (fwdEdges g) g.ids.length dst src) g edgeId src dst) = true
    · have hnoCycle : (decide (src = dst) || canReachIn (fwdEdges g) g.ids.length dst src) = false := by
        cases hc : (decide (src = dst) || canReachIn (fwdEdges g) g.ids.length dst src)
        · rfl
        · exfalso
          simp only [isFwdEdge, isEdgeFeedback, mkConnectEdge, hc,
                     Bool.true_or, Bool.not_true, Bool.false_and] at hfwd
          exact Bool.noConfusion hfwd
      have hnoConn : ¬ Conn (fwdEdges g) dst src := by
        intro hconn
        have htrue := (connect_fwd_iff_exec g src dst).mpr hconn
        rw [hnoCycle] at htrue
        exact Bool.noConfusion htrue
      have hrest :
          filterList
            (isFwdEdge { g with edges := mkConnectEdge (decide (src = dst) || canReachIn (fwdEdges g) g.ids.length dst src) g edgeId src dst :: g.edges })
            g.edges = fwdEdges g := rfl
      have hfeq :
          fwdEdges { g with edges := mkConnectEdge (decide (src = dst) || canReachIn (fwdEdges g) g.ids.length dst src) g edgeId src dst :: g.edges } =
          mkConnectEdge (decide (src = dst) || canReachIn (fwdEdges g) g.ids.length dst src) g edgeId src dst :: fwdEdges g := by
        change filterList _ (_ :: g.edges) = _
        unfold filterList
        split
        · rw [hrest]
        · next hnot => exact absurd hfwd hnot
      rw [hfeq]
      intro n hloop
      rcases FPath_cons_cases hloop with h_old | ⟨hn_src, hdst_n⟩
      · exact hac n h_old
      · exact hnoConn (Conn.trans' hdst_n hn_src)
    · have hrest :
          filterList
            (isFwdEdge { g with edges := mkConnectEdge (decide (src = dst) || canReachIn (fwdEdges g) g.ids.length dst src) g edgeId src dst :: g.edges })
            g.edges = fwdEdges g := rfl
      have hfeq :
          fwdEdges { g with edges := mkConnectEdge (decide (src = dst) || canReachIn (fwdEdges g) g.ids.length dst src) g edgeId src dst :: g.edges } =
          fwdEdges g := by
        change filterList _ (_ :: g.edges) = _
        unfold filterList
        split
        · next htrue => exact absurd htrue hfwd
        · exact hrest
      rw [hfeq]
      exact hac

-- 添加虚线反馈边对第一阶段全部前向语义完全零干扰
theorem feedback_keeps_phase1 (g : Graph) (e : Edge) (hfb : isEdgeFeedback e = true) :
    fwdEdges { g with edges := e :: g.edges } = fwdEdges g := by
  have hnot : isFwdEdge { g with edges := e :: g.edges } e = false := by
    simp [isFwdEdge, hfb]
  change filterList (isFwdEdge { g with edges := e :: g.edges }) (e :: g.edges) = fwdEdges g
  simp only [filterList, hnot]
  rfl

-- ============================================================
-- 6. 体量守恒律与可执行 / 逻辑求值等价性
-- ============================================================

def sumSegsBy (p : Seg → Bool) (segs : List Seg) : Nat :=
  match segs with
  | [] => 0
  | s :: rest => (if p s then s.len else 0) + sumSegsBy p rest

theorem sumSegsBy_congr (p q : Seg → Bool) (segs : List Seg)
    (hpq : ∀ s, p s = q s) : sumSegsBy p segs = sumSegsBy q segs := by
  induction segs with
  | nil => rfl
  | cons s rest ih =>
    simp only [sumSegsBy]
    have hite : (if p s then s.len else 0) = (if q s then s.len else 0) := by
      have h := hpq s
      cases hp : p s <;> cases hq : q s
      · rfl
      · rw [hp, hq] at h; exact Bool.noConfusion h
      · rw [hp, hq] at h; exact Bool.noConfusion h
      · rfl
    rw [hite, ih]

def ownWeightExec (g : Graph) (nid : NodeId) : Nat :=
  match nodeRole g nid with
  | some .sink => 0
  | _ => sumSegsBy (fun s => decide (s.origin = nid)) g.segs

def inWeightExec (g : Graph) (nid : NodeId) : Nat :=
  sumSegsBy (fun s => !decide (s.origin = nid) && reachFwdBool g s.id s.origin nid) g.segs

def weightAtExec (g : Graph) (nid : NodeId) : Nat :=
  ownWeightExec g nid + inWeightExec g nid

noncomputable def ownWeight (g : Graph) (nid : NodeId) : Nat :=
  let _ := Classical.propDecidable
  match nodeRole g nid with
  | some .sink => 0
  | _ => sumSegsBy (fun s => decide (s.origin = nid)) g.segs

noncomputable def inWeight (g : Graph) (nid : NodeId) : Nat :=
  let _ := Classical.propDecidable
  sumSegsBy (fun s => decide (s.origin ≠ nid ∧ ReachFwd (fwdEdges g) s.id s.origin nid)) g.segs

noncomputable def weightAt (g : Graph) (nid : NodeId) : Nat :=
  ownWeight g nid + inWeight g nid

theorem ownWeightExec_eq_ownWeight (g : Graph) (nid : NodeId) :
    ownWeightExec g nid = ownWeight g nid := by
  unfold ownWeightExec ownWeight
  cases nodeRole g nid with
  | none =>
    apply sumSegsBy_congr; intro s
    apply bool_eq_decide; rw [decide_eq_true_eq]
  | some r =>
    cases r
    · apply sumSegsBy_congr; intro s
      apply bool_eq_decide; rw [decide_eq_true_eq]
    · apply sumSegsBy_congr; intro s
      apply bool_eq_decide; rw [decide_eq_true_eq]
    · rfl

theorem inWeightExec_eq_inWeight (g : Graph) (nid : NodeId) :
    inWeightExec g nid = inWeight g nid := by
  unfold inWeightExec inWeight
  apply sumSegsBy_congr
  intro s
  apply bool_eq_decide
  rw [bool_and_iff]
  constructor
  · intro ⟨hne, hrb⟩
    have hne' : s.origin ≠ nid := by
      intro heq; subst heq; simp at hne
    exact ⟨hne', (reachFwdBool_iff_reachFwd g s.id s.origin nid).mp hrb⟩
  · intro ⟨hne, hrf⟩
    refine ⟨?_, (reachFwdBool_iff_reachFwd g s.id s.origin nid).mpr hrf⟩
    cases hd : decide (s.origin = nid) with
    | false => rfl
    | true => exact absurd (of_decide_eq_true hd) hne

theorem weightAtExec_eq_weightAt (g : Graph) (nid : NodeId) :
    weightAtExec g nid = weightAt g nid := by
  unfold weightAtExec weightAt
  rw [ownWeightExec_eq_ownWeight, inWeightExec_eq_inWeight]

theorem conservation (g : Graph) (nid : NodeId) :
    (nodeRole g nid = some .compute → weightAt g nid = ownWeight g nid + inWeight g nid) ∧
    (nodeRole g nid = some .sink → ownWeight g nid = 0 ∧ weightAt g nid = inWeight g nid) := by
  constructor
  · intro _; rfl
  · intro hsink
    have ho : ownWeight g nid = 0 := by simp [ownWeight, hsink]
    exact ⟨ho, by simp [weightAt, ho]⟩

-- 局部逐边递推（Bellman 聚合）与全局 ReachFwd 等价性
theorem ReachFwd_trans {edges : List Edge} {sid : SegId} {a b c : NodeId}
    (h1 : ReachFwd edges sid a b) (h2 : ReachFwd edges sid b c) :
    ReachFwd edges sid a c := by
  induction h1 with
  | refl _ => exact h2
  | step e he ha hsrc hdst _ ih =>
    exact ReachFwd.step e he ha hsrc hdst (ih h2)

theorem reachFwd_bellman_iff (g : Graph) (sid : SegId) (orig nid : NodeId)
    (hne : orig ≠ nid) :
    ReachFwd (fwdEdges g) sid orig nid ↔
    ∃ e ∈ fwdEdges g, e.dst = nid ∧ edgeAllows e sid = true ∧
      ReachFwd (fwdEdges g) sid orig e.src := by
  constructor
  · intro hr
    induction hr with
    | refl a => exact absurd rfl hne
    | @step a d c e he ha hsrc hdst hr' ih =>
      by_cases hdc : d = c
      · subst hdc
        refine ⟨e, he, hdst, ha, ?_⟩
        rw [hsrc]
        exact ReachFwd.refl a
      · rcases ih hdc with ⟨e', he', hdst', ha', hreach'⟩
        refine ⟨e', he', hdst', ha', ?_⟩
        have hstep1 : ReachFwd (fwdEdges g) sid a d :=
          ReachFwd.step e he ha hsrc hdst (ReachFwd.refl d)
        exact ReachFwd_trans hstep1 hreach'
  · intro ⟨e, he, hdst, ha, hreach⟩
    exact ReachFwd_trans hreach (ReachFwd.step e he ha rfl hdst (ReachFwd.refl nid))

-- 无环保证字段永不沿前向边回流到其起源节点
theorem acyclic_no_self_reentry (g : Graph) (sid : SegId) (orig : NodeId)
    (hac : FwdAcyclic (fwdEdges g)) :
    ∀ e ∈ fwdEdges g, e.dst = orig → ¬ ReachFwd (fwdEdges g) sid orig e.src := by
  intro e he hdst hrf
  have hc := (ReachFwd_iff_Conn_filtered g sid orig e.src).mp hrf
  have hfp_sub : ∀ {a b}, FPath (fwdEdgesForSeg g sid) a b → FPath (fwdEdges g) a b := by
    intro a b hp
    induction hp with
    | single e' he' => exact FPath.single e' ((mem_filterList_iff _ _ _).mp he').1
    | trans _ _ ih1 ih2 => exact FPath.trans ih1 ih2
  have hconn_fwd : Conn (fwdEdges g) orig e.src :=
    hc.elim Or.inl (fun hp => Or.inr (hfp_sub hp))
  have h1 : FPath (fwdEdges g) e.src orig := by
    rw [← hdst]; exact FPath.single e he
  rcases hconn_fwd with heq | hfp
  · rw [heq] at h1; exact hac e.src h1
  · exact hac e.src (FPath.trans h1 hfp)

theorem mkConnectEdge_sink_isFeedback (isCycle : Bool) (g : Graph) (edgeId : String) (src dst : NodeId)
    (hs : nodeRole g src = some .sink) :
    (mkConnectEdge isCycle g edgeId src dst).isFeedback = true := by
  unfold mkConnectEdge
  unfold nodeRole at hs
  cases hf : findFirstNode g.nodes src with
  | none => rw [hf] at hs; cases hs
  | some nd =>
    rw [hf] at hs
    injection hs with hr
    simp [hr]

-- 连线保持 Sink 零前向输出边界
theorem connectEdgeExec_preserves_sinkNoFwdOut (g : Graph) (edgeId : String) (src dst : NodeId)
    (hsink : ∀ e ∈ fwdEdges g, nodeRole g e.src ≠ some .sink) :
    ∀ e ∈ fwdEdges (connectEdgeExec g edgeId src dst),
      nodeRole (connectEdgeExec g edgeId src dst) e.src ≠ some .sink := by
  unfold connectEdgeExec
  dsimp only
  split
  · exact hsink
  · let newE := mkConnectEdge (decide (src = dst) || canReachIn (fwdEdges g) g.ids.length dst src) g edgeId src dst
    have hrest : filterList (isFwdEdge { g with edges := newE :: g.edges }) g.edges = fwdEdges g := rfl
    have hrole : ∀ x, nodeRole { g with edges := newE :: g.edges } x = nodeRole g x := fun _ => rfl
    by_cases hfwd : isFwdEdge { g with edges := newE :: g.edges } newE = true
    · have hsrcNotSink : nodeRole g src ≠ some .sink := by
        intro hs
        have hfb := mkConnectEdge_sink_isFeedback
          (decide (src = dst) || canReachIn (fwdEdges g) g.ids.length dst src) g edgeId src dst hs
        have hnot : isFwdEdge { g with edges := newE :: g.edges } newE = false := by
          simp [isFwdEdge, isEdgeFeedback, newE, hfb]
        rw [hfwd] at hnot
        exact Bool.noConfusion hnot
      have hfeq : fwdEdges { g with edges := newE :: g.edges } = newE :: fwdEdges g := by
        change filterList _ (newE :: g.edges) = _
        unfold filterList
        split
        · rw [hrest]
        · next hnot => exact absurd hfwd hnot
      change ∀ e ∈ fwdEdges { g with edges := newE :: g.edges },
        nodeRole { g with edges := newE :: g.edges } e.src ≠ some .sink
      rw [hfeq]
      intro e he
      rw [hrole]
      rcases List.mem_cons.mp he with rfl | he'
      · exact hsrcNotSink
      · exact hsink e he'
    · have hfeq : fwdEdges { g with edges := newE :: g.edges } = fwdEdges g := by
        change filterList _ (newE :: g.edges) = _
        unfold filterList
        split
        · next htrue => exact absurd htrue hfwd
        · exact hrest
      change ∀ e ∈ fwdEdges { g with edges := newE :: g.edges },
        nodeRole { g with edges := newE :: g.edges } e.src ≠ some .sink
      rw [hfeq]
      intro e he
      rw [hrole]
      exact hsink e he

-- ============================================================
-- 7. 全周期有界追踪状态机 & 必然停机定理
-- ============================================================

inductive TraceAction where
  | birth
  | process
  | terminate
  | cycleReentry
  deriving DecidableEq, Repr

def traceStep (g : Graph) (sid : SegId) :
    Nat → NodeId → List NodeId → List (NodeId × TraceAction)
  | 0, _, _ => []
  | fuel + 1, curr, pathVisited =>
      let outs := filterList (fun e => decide (e.src = curr) && edgeAllows e sid) g.edges
      outs.foldl (fun acc e =>
        if memStr e.dst pathVisited then
          acc ++ [(e.dst, .cycleReentry)]
        else
          let act := match nodeRole g e.dst with
            | some .sink => TraceAction.terminate
            | _ => TraceAction.process
          acc ++ [(e.dst, act)] ++ traceStep g sid fuel e.dst (e.dst :: pathVisited)
      ) []

def traceSegmentLifecycle (g : Graph) (sid : SegId) : List (NodeId × TraceAction) :=
  match g.segs.find? (fun s => decide (s.id = sid)) with
  | none => []
  | some s => (s.origin, .birth) :: traceStep g sid g.ids.length s.origin [s.origin]

theorem trace_always_terminates (g : Graph) (sid : SegId) :
    ∃ res, traceSegmentLifecycle g sid = res :=
  ⟨traceSegmentLifecycle g sid, rfl⟩

-- ============================================================
-- 8. 完整可执行合规检验器 (\`verifySpec\`) 与 14 项全量等价证明
-- ============================================================

def checkNodeIdsUnique (g : Graph) : Bool :=
  allUniqueStr g.ids

def checkSegIdsUnique (g : Graph) : Bool :=
  allUniqueStr (g.segs.map (·.id))

def checkColorUnique (g : Graph) : Bool :=
  allUniqueStr (g.segs.map (·.color))

def checkSegOriginsValid (g : Graph) : Bool :=
  g.segs.all fun s => memStr s.origin g.ids

def checkSegLensPos (g : Graph) : Bool :=
  g.segs.all fun s => decide (s.len > 0)

def checkConcreteEdgesValid (g : Graph) : Bool :=
  allEdges (filterList (fun e => !e.isAbstractDomainFlow) g.edges)
    (fun e => memStr e.src g.ids && memStr e.dst g.ids)

def checkSinkNoOwn (g : Graph) : Bool :=
  g.segs.all fun s =>
    match nodeRole g s.origin with
    | some .sink => false
    | _ => true

def checkSinkNoFwdOut (g : Graph) : Bool :=
  allEdges (fwdEdges g) fun e =>
    match nodeRole g e.src with
    | some .sink => false
    | _ => true

def checkSourceNoFwdIn (g : Graph) : Bool :=
  allEdges (fwdEdges g) fun e =>
    match nodeRole g e.dst with
    | some .source => false
    | _ => true

def checkFwdAcyclic (g : Graph) : Bool :=
  allEdges (fwdEdges g) fun e => !canReachIn (fwdEdges g) g.ids.length e.dst e.src

def checkFilterRefsValid (g : Graph) : Bool :=
  let allSegIds := g.segs.map (·.id)
  allEdges g.edges fun e =>
    e.blocked.all (fun sid => memStr sid allSegIds) &&
    e.allowed.all (fun sid => memStr sid allSegIds)

def checkFilterNonEmpty (g : Graph) : Bool :=
  allEdges g.edges fun e =>
    if e.blocked.isEmpty && e.allowed.isEmpty then true
    else
      let hasUpstream := g.segs.any fun s => reachFwdBool g s.id s.origin e.src
      if !hasUpstream then true
      else g.segs.any fun s => reachFwdBool g s.id s.origin e.src && edgeAllows e s.id

def groupParentEdges : List Group → List Edge
  | [] => []
  | grp :: rest =>
    match grp.parentId with
    | none => groupParentEdges rest
    | some pid =>
      { id := grp.id, src := grp.id, dst := pid, isFeedback := false,
        blocked := [], allowed := [], isAbstractDomainFlow := false } :: groupParentEdges rest

def groupReachesRoot (groups : List Group) : Nat → GroupId → Bool
  | 0, _ => false
  | fuel + 1, gid =>
    match groups.find? (fun grp => decide (grp.id = gid)) with
    | none => true
    | some grp =>
      match grp.parentId with
      | none => true
      | some pid => groupReachesRoot groups fuel pid

def checkGroupHierarchyAcyclic (g : Graph) : Bool :=
  allUniqueStr g.groupIds &&
  g.groups.all (fun grp => groupReachesRoot g.groups (g.groups.length + 1) grp.id)

def domainFwdEdges (g : Graph) : List Edge :=
  filterList
    (fun e => e.isAbstractDomainFlow && !isEdgeFeedback e && memStr e.src g.groupIds && memStr e.dst g.groupIds)
    g.edges

theorem domainFwdEdges_endpoints_in_groupIds (g : Graph) :
    ∀ e ∈ domainFwdEdges g, e.src ∈ g.groupIds ∧ e.dst ∈ g.groupIds := by
  intro e he
  have hdom := ((mem_filterList_iff _ g.edges e).mp he).2
  have h1 := (bool_and_iff _ _).mp hdom
  have h2 := (bool_and_iff _ _).mp h1.1
  exact ⟨(memStr_iff e.src g.groupIds).mp h2.2, (memStr_iff e.dst g.groupIds).mp h1.2⟩

def checkDomainEdgesAcyclic (g : Graph) : Bool :=
  let domEdges := domainFwdEdges g
  allEdges domEdges fun e => !canReachIn domEdges g.groupIds.length e.dst e.src

def verifySpec (g : Graph) : Bool :=
  checkNodeIdsUnique g &&
  checkSegIdsUnique g &&
  checkColorUnique g &&
  checkSegOriginsValid g &&
  checkSegLensPos g &&
  checkConcreteEdgesValid g &&
  checkSinkNoOwn g &&
  checkSinkNoFwdOut g &&
  checkSourceNoFwdIn g &&
  checkFwdAcyclic g &&
  checkFilterRefsValid g &&
  checkFilterNonEmpty g &&
  checkGroupHierarchyAcyclic g &&
  checkDomainEdgesAcyclic g

-- 目标数学合规结构（14 项核心逻辑公理）
structure ValidGraph (g : Graph) : Prop where
  nodeIdsUnique       : g.ids.Nodup
  segIdsUnique        : (g.segs.map (·.id)).Nodup
  colorUnique         : (g.segs.map (·.color)).Nodup
  segOriginsValid     : ∀ s ∈ g.segs, s.origin ∈ g.ids
  segLensPos          : ∀ s ∈ g.segs, s.len > 0
  concreteEdgesValid  : ∀ e ∈ g.edges, e.isAbstractDomainFlow = false → e.src ∈ g.ids ∧ e.dst ∈ g.ids
  sinkNoOwn           : ∀ s ∈ g.segs, nodeRole g s.origin ≠ some .sink
  sinkNoFwdOut        : ∀ e ∈ fwdEdges g, nodeRole g e.src ≠ some .sink
  sourceNoFwdIn       : ∀ e ∈ fwdEdges g, nodeRole g e.dst ≠ some .source
  fwdAcyclic          : FwdAcyclic (fwdEdges g)
  filterRefsValid     : ∀ e ∈ g.edges,
      (∀ sid ∈ e.blocked, sid ∈ g.segs.map (·.id)) ∧
      (∀ sid ∈ e.allowed, sid ∈ g.segs.map (·.id))
  filterNonEmpty      : ∀ e ∈ g.edges,
      (e.blocked ≠ [] ∨ e.allowed ≠ []) →
      (∃ s ∈ g.segs, ReachFwd (fwdEdges g) s.id s.origin e.src) →
      (∃ s ∈ g.segs, ReachFwd (fwdEdges g) s.id s.origin e.src ∧ edgeAllows e s.id = true)
  groupIdsUnique      : g.groupIds.Nodup
  groupHierarchyAcyclic : FwdAcyclic (groupParentEdges g.groups)
  domainEdgesAcyclic  : FwdAcyclic (domainFwdEdges g)

-- 子定理：子域父指针辅助引理
theorem findGroup_of_mem {groups : List Group} (hnodup : (groups.map (·.id)).Nodup)
    {grp : Group} (hm : grp ∈ groups) :
    groups.find? (fun x => decide (x.id = grp.id)) = some grp := by
  induction groups with
  | nil => cases hm
  | cons x xs ih =>
    simp only [List.map_cons, List.nodup_cons] at hnodup
    rcases hnodup with ⟨hnin, hxs⟩
    unfold List.find?
    rcases List.mem_cons.mp hm with rfl | hmxs
    · simp
    · have hne : x.id ≠ grp.id := by
        intro heq
        apply hnin
        rw [heq]
        exact List.mem_map.mpr ⟨grp, hmxs, rfl⟩
      have hdf : decide (x.id = grp.id) = false := decide_eq_false hne
      rw [hdf]
      exact ih hxs hmxs

theorem mem_groupParentEdges_of_parent {groups : List Group} {grp : Group} {pid : GroupId}
    (hm : grp ∈ groups) (hp : grp.parentId = some pid) :
    { id := grp.id, src := grp.id, dst := pid, isFeedback := false,
      blocked := [], allowed := [], isAbstractDomainFlow := false } ∈ groupParentEdges groups := by
  induction groups with
  | nil => cases hm
  | cons x xs ih =>
    unfold groupParentEdges
    rcases List.mem_cons.mp hm with rfl | hxs
    · rw [hp]
      exact List.mem_cons.mpr (Or.inl rfl)
    · cases hx : x.parentId
      · exact ih hxs
      · exact List.mem_cons.mpr (Or.inr (ih hxs))

theorem mem_groupParentEdges_inv {groups : List Group} {e : Edge}
    (he : e ∈ groupParentEdges groups) :
    ∃ grp ∈ groups, grp.id = e.src ∧ grp.parentId = some e.dst := by
  induction groups with
  | nil => simp [groupParentEdges] at he
  | cons x xs ih =>
    unfold groupParentEdges at he
    cases hx : x.parentId with
    | none =>
      rw [hx] at he
      rcases ih he with ⟨g', hm, h1, h2⟩
      exact ⟨g', List.mem_cons.mpr (Or.inr hm), h1, h2⟩
    | some pid =>
      rw [hx] at he
      rcases List.mem_cons.mp he with rfl | hrest
      · exact ⟨x, List.mem_cons.mpr (Or.inl rfl), rfl, hx⟩
      · rcases ih hrest with ⟨g', hm, h1, h2⟩
        exact ⟨g', List.mem_cons.mpr (Or.inr hm), h1, h2⟩

theorem no_root_on_group_loop (groups : List Group) (hn : (groups.map (·.id)).Nodup) :
    ∀ (fuel : Nat) (x : GroupId),
    FPath (groupParentEdges groups) x x → groupReachesRoot groups fuel x = false := by
  intro fuel
  induction fuel with
  | zero => intro _ _; rfl
  | succ k ih =>
    intro x hx
    rcases FPath_first_step hx with ⟨e, he, hsrc, hconn⟩
    rcases mem_groupParentEdges_inv he with ⟨grp, hgrp, hgid, hpid⟩
    have hgx : grp.id = x := by rw [hgid, hsrc]
    have hfind : groups.find? (fun y => decide (y.id = x)) = some grp := by
      rw [← hgx]; exact findGroup_of_mem hn hgrp
    unfold groupReachesRoot
    rw [hfind]
    dsimp only
    rw [hpid]
    have hloop_dst : FPath (groupParentEdges groups) e.dst e.dst := by
      have h1 : FPath (groupParentEdges groups) x e.dst := by
        rw [← hsrc]; exact FPath.single e he
      rcases hconn with heq | hfp
      · rw [heq] at h1 ⊢; exact h1
      · exact FPath.trans hfp h1
    exact ih e.dst hloop_dst

theorem walk_of_groupReachesRoot_false (groups : List Group)
    (hac : FwdAcyclic (groupParentEdges groups)) :
    ∀ (fuel : Nat) (gid : GroupId),
    groupReachesRoot groups fuel gid = false →
    ∃ p : List GroupId, p.length = fuel ∧ p.Nodup ∧
      (∀ x ∈ p, x ∈ groups.map (·.id)) ∧
      (∀ x ∈ p, x = gid ∨ FPath (groupParentEdges groups) gid x) := by
  intro fuel
  induction fuel with
  | zero =>
    intro gid _
    exact ⟨[], rfl, List.nodup_nil, (fun _ h => by cases h), (fun _ h => by cases h)⟩
  | succ k ih =>
    intro gid hfalse
    unfold groupReachesRoot at hfalse
    cases hfind : groups.find? (fun grp => decide (grp.id = gid)) with
    | none => rw [hfind] at hfalse; exact Bool.noConfusion hfalse
    | some grp =>
      rw [hfind] at hfalse
      dsimp only at hfalse
      have ⟨hmem, hdeq⟩ := listFind_some groups (fun grp => decide (grp.id = gid)) grp hfind
      have hgid : grp.id = gid := of_decide_eq_true hdeq
      cases hpar : grp.parentId with
      | none => rw [hpar] at hfalse; exact Bool.noConfusion hfalse
      | some pid =>
        rw [hpar] at hfalse
        dsimp only at hfalse
        rcases ih pid hfalse with ⟨p, hlen, hnodup, hsub, hreach⟩
        have hedge := mem_groupParentEdges_of_parent hmem hpar
        have hstep : FPath (groupParentEdges groups) gid pid := by
          rw [← hgid]
          exact FPath.single _ hedge
        have hnin : gid ∉ p := by
          intro hin
          rcases hreach gid hin with heq | hfp
          · rw [← heq] at hstep
            exact hac gid hstep
          · exact hac gid (FPath.trans hstep hfp)
        refine ⟨gid :: p, ?_, (List.nodup_cons).mpr ⟨hnin, hnodup⟩, ?_, ?_⟩
        · simp only [List.length_cons, hlen]
        · intro x hx
          rcases List.mem_cons.mp hx with rfl | hp
          · exact List.mem_map.mpr ⟨grp, hmem, hgid⟩
          · exact hsub x hp
        · intro x hx
          rcases List.mem_cons.mp hx with rfl | hp
          · exact Or.inl rfl
          · rcases hreach x hp with rfl | hfp
            · exact Or.inr hstep
            · exact Or.inr (FPath.trans hstep hfp)

theorem checkGroupHierarchyAcyclic_iff (g : Graph) :
    checkGroupHierarchyAcyclic g = true ↔
    g.groupIds.Nodup ∧ FwdAcyclic (groupParentEdges g.groups) := by
  unfold checkGroupHierarchyAcyclic
  rw [bool_and_iff, allUniqueStr_iff_nodup, listAll_iff]
  constructor
  · intro ⟨hnodup, hall⟩
    refine ⟨hnodup, fun n hloop => ?_⟩
    rcases FPath_first_step hloop with ⟨e, he, hsrc, _⟩
    rcases mem_groupParentEdges_inv he with ⟨grp, hgrp, hgid, _⟩
    have hgn : grp.id = n := by rw [hgid, hsrc]
    have htrue := hall grp hgrp
    rw [hgn] at htrue
    have hfalse := no_root_on_group_loop g.groups hnodup (g.groups.length + 1) n hloop
    rw [htrue] at hfalse
    exact Bool.noConfusion hfalse
  · intro ⟨hnodup, hac⟩
    refine ⟨hnodup, fun grp _ => ?_⟩
    cases hres : groupReachesRoot g.groups (g.groups.length + 1) grp.id with
    | true => rfl
    | false =>
      exfalso
      rcases walk_of_groupReachesRoot_false g.groups hac (g.groups.length + 1) grp.id hres
        with ⟨p, hlen, hp_nodup, hp_sub, _⟩
      have hle : p.length ≤ g.groupIds.length := nodup_length_le_of_subset p hp_nodup g.groupIds hp_sub
      have hlen_ids : g.groupIds.length = g.groups.length := by simp [Graph.groupIds]
      omega

theorem checkFwdAcyclic_iff (g : Graph) :
    checkFwdAcyclic g = true ↔ FwdAcyclic (fwdEdges g) := by
  unfold checkFwdAcyclic
  rw [allEdges_iff]
  constructor
  · intro hall n hloop
    rcases FPath_first_step hloop with ⟨e, he, hsrc, hconn⟩
    have hn : (!canReachIn (fwdEdges g) g.ids.length e.dst e.src) = true := hall e he
    have hfalse : canReachIn (fwdEdges g) g.ids.length e.dst e.src = false := by
      cases hb : canReachIn (fwdEdges g) g.ids.length e.dst e.src with
      | false => rfl
      | true => rw [hb] at hn; exact Bool.noConfusion hn
    have hconn_ds : Conn (fwdEdges g) e.dst e.src := by rw [hsrc]; exact hconn
    have htrue := (canReachIn_iff (fwdEdges g) g.ids (fwdEdges_endpoints_in_ids g) e.dst e.src).mpr hconn_ds
    rw [hfalse] at htrue
    exact Bool.noConfusion htrue
  · intro hac e he
    cases hb : canReachIn (fwdEdges g) g.ids.length e.dst e.src with
    | false => rfl
    | true =>
      exfalso
      have hconn := (canReachIn_iff (fwdEdges g) g.ids (fwdEdges_endpoints_in_ids g) e.dst e.src).mp hb
      have h1 : FPath (fwdEdges g) e.src e.dst := FPath.single e he
      rcases hconn with heq | hfp
      · rw [heq] at h1; exact hac e.src h1
      · exact hac e.src (FPath.trans h1 hfp)

theorem checkDomainEdgesAcyclic_iff (g : Graph) :
    checkDomainEdgesAcyclic g = true ↔ FwdAcyclic (domainFwdEdges g) := by
  unfold checkDomainEdgesAcyclic
  rw [allEdges_iff]
  constructor
  · intro hall n hloop
    rcases FPath_first_step hloop with ⟨e, he, hsrc, hconn⟩
    have hn : (!canReachIn (domainFwdEdges g) g.groupIds.length e.dst e.src) = true := hall e he
    have hfalse : canReachIn (domainFwdEdges g) g.groupIds.length e.dst e.src = false := by
      cases hb : canReachIn (domainFwdEdges g) g.groupIds.length e.dst e.src with
      | false => rfl
      | true => rw [hb] at hn; exact Bool.noConfusion hn
    have hconn_ds : Conn (domainFwdEdges g) e.dst e.src := by rw [hsrc]; exact hconn
    have htrue := (canReachIn_iff (domainFwdEdges g) g.groupIds (domainFwdEdges_endpoints_in_groupIds g) e.dst e.src).mpr hconn_ds
    rw [hfalse] at htrue
    exact Bool.noConfusion htrue
  · intro hac e he
    cases hb : canReachIn (domainFwdEdges g) g.groupIds.length e.dst e.src with
    | false => rfl
    | true =>
      exfalso
      have hconn := (canReachIn_iff (domainFwdEdges g) g.groupIds (domainFwdEdges_endpoints_in_groupIds g) e.dst e.src).mp hb
      have h1 : FPath (domainFwdEdges g) e.src e.dst := FPath.single e he
      rcases hconn with heq | hfp
      · rw [heq] at h1; exact hac e.src h1
      · exact hac e.src (FPath.trans h1 hfp)

theorem verifySpec_iff_valid (g : Graph) :
    verifySpec g = true ↔ ValidGraph g := by
  unfold verifySpec
  simp only [bool_and_iff]
  have h1 : checkNodeIdsUnique g = true ↔ g.ids.Nodup :=
    allUniqueStr_iff_nodup g.ids
  have h2 : checkSegIdsUnique g = true ↔ (g.segs.map (·.id)).Nodup :=
    allUniqueStr_iff_nodup _
  have h3 : checkColorUnique g = true ↔ (g.segs.map (·.color)).Nodup :=
    allUniqueStr_iff_nodup _
  have h4 : checkSegOriginsValid g = true ↔ ∀ s ∈ g.segs, s.origin ∈ g.ids := by
    unfold checkSegOriginsValid
    rw [listAll_iff]
    constructor
    · intro hall s hs; exact (memStr_iff _ _).mp (hall s hs)
    · intro hall s hs; exact (memStr_iff _ _).mpr (hall s hs)
  have h5 : checkSegLensPos g = true ↔ ∀ s ∈ g.segs, s.len > 0 := by
    unfold checkSegLensPos
    rw [listAll_iff]
    constructor
    · intro hall s hs; exact of_decide_eq_true (hall s hs)
    · intro hall s hs; exact decide_eq_true (hall s hs)
  have h6 : checkConcreteEdgesValid g = true ↔
      ∀ e ∈ g.edges, e.isAbstractDomainFlow = false → e.src ∈ g.ids ∧ e.dst ∈ g.ids := by
    unfold checkConcreteEdgesValid
    rw [allEdges_iff]
    constructor
    · intro hall e he hna
      have hmem : e ∈ filterList (fun e => !e.isAbstractDomainFlow) g.edges :=
        (mem_filterList_iff _ _ _).mpr ⟨he, by rw [hna]; rfl⟩
      have hpair := (bool_and_iff _ _).mp (hall e hmem)
      exact ⟨(memStr_iff _ _).mp hpair.1, (memStr_iff _ _).mp hpair.2⟩
    · intro hall e he
      have hm := (mem_filterList_iff (fun e => !e.isAbstractDomainFlow) g.edges e).mp he
      have hna : e.isAbstractDomainFlow = false := by
        cases hf : e.isAbstractDomainFlow <;> simp_all
      have hp := hall e hm.1 hna
      exact (bool_and_iff _ _).mpr ⟨(memStr_iff _ _).mpr hp.1, (memStr_iff _ _).mpr hp.2⟩
  have h7 : checkSinkNoOwn g = true ↔ ∀ s ∈ g.segs, nodeRole g s.origin ≠ some .sink := by
    unfold checkSinkNoOwn
    rw [listAll_iff]
    constructor
    · intro hall s hs hsink
      have ht := hall s hs
      rw [hsink] at ht
      exact Bool.noConfusion ht
    · intro hall s hs
      cases hr : nodeRole g s.origin with
      | none => rfl
      | some r => cases r with
        | source => rfl
        | compute => rfl
        | sink => exact absurd hr (hall s hs)
  have h8 : checkSinkNoFwdOut g = true ↔ ∀ e ∈ fwdEdges g, nodeRole g e.src ≠ some .sink := by
    unfold checkSinkNoFwdOut
    rw [allEdges_iff]
    constructor
    · intro hall e he hsink
      have ht := hall e he
      rw [hsink] at ht
      exact Bool.noConfusion ht
    · intro hall e he
      cases hr : nodeRole g e.src with
      | none => rfl
      | some r => cases r with
        | source => rfl
        | compute => rfl
        | sink => exact absurd hr (hall e he)
  have h9 : checkSourceNoFwdIn g = true ↔ ∀ e ∈ fwdEdges g, nodeRole g e.dst ≠ some .source := by
    unfold checkSourceNoFwdIn
    rw [allEdges_iff]
    constructor
    · intro hall e he hsrc
      have ht := hall e he
      rw [hsrc] at ht
      exact Bool.noConfusion ht
    · intro hall e he
      cases hr : nodeRole g e.dst with
      | none => rfl
      | some r => cases r with
        | source => exact absurd hr (hall e he)
        | compute => rfl
        | sink => rfl
  have h10 := checkFwdAcyclic_iff g
  have h11 : checkFilterRefsValid g = true ↔
      ∀ e ∈ g.edges, (∀ sid ∈ e.blocked, sid ∈ g.segs.map (·.id)) ∧
        (∀ sid ∈ e.allowed, sid ∈ g.segs.map (·.id)) := by
    unfold checkFilterRefsValid
    rw [allEdges_iff]
    constructor
    · intro hall e he
      have hp := (bool_and_iff _ _).mp (hall e he)
      have hp1 := (listAll_iff _ _).mp hp.1
      have hp2 := (listAll_iff _ _).mp hp.2
      exact ⟨fun sid hs => (memStr_iff _ _).mp (hp1 sid hs),
             fun sid hs => (memStr_iff _ _).mp (hp2 sid hs)⟩
    · intro hall e he
      rcases hall e he with ⟨hb, ha⟩
      refine (bool_and_iff _ _).mpr ⟨?_, ?_⟩
      · exact (listAll_iff _ _).mpr fun sid hs => (memStr_iff _ _).mpr (hb sid hs)
      · exact (listAll_iff _ _).mpr fun sid hs => (memStr_iff _ _).mpr (ha sid hs)
  have h12 : checkFilterNonEmpty g = true ↔
      ∀ e ∈ g.edges, (e.blocked ≠ [] ∨ e.allowed ≠ []) →
        (∃ s ∈ g.segs, ReachFwd (fwdEdges g) s.id s.origin e.src) →
        (∃ s ∈ g.segs, ReachFwd (fwdEdges g) s.id s.origin e.src ∧ edgeAllows e s.id = true) := by
    unfold checkFilterNonEmpty
    rw [allEdges_iff]
    constructor
    · intro hall e he hne hup
      have hchk := hall e he
      split at hchk
      · next hemp =>
        have hpair := (bool_and_iff _ _).mp hemp
        have hb := (listIsEmpty_iff _).mp hpair.1
        have ha := (listIsEmpty_iff _).mp hpair.2
        exact absurd hne (fun h => h.elim (fun h1 => h1 hb) (fun h2 => h2 ha))
      · dsimp only at hchk
        split at hchk
        · next hnotup =>
          rcases hup with ⟨s, hs, hrf⟩
          have hup_b : (g.segs.any fun s => reachFwdBool g s.id s.origin e.src) = true :=
            (listAny_iff _ _).mpr ⟨s, hs, (reachFwdBool_iff_reachFwd g s.id s.origin e.src).mpr hrf⟩
          rw [hup_b] at hnotup
          exact Bool.noConfusion hnotup
        · rcases (listAny_iff _ _).mp hchk with ⟨s, hs, hpair⟩
          have hp := (bool_and_iff _ _).mp hpair
          exact ⟨s, hs, (reachFwdBool_iff_reachFwd g s.id s.origin e.src).mp hp.1, hp.2⟩
    · intro hall e he
      split
      · rfl
      · next hnotempty =>
        dsimp only
        split
        · rfl
        · next hnotnotup =>
          have hne : e.blocked ≠ [] ∨ e.allowed ≠ [] := by
            cases hbl : e.blocked with
            | nil =>
              cases hal : e.allowed with
              | nil => exfalso; apply hnotempty; rw [hbl, hal]; rfl
              | cons _ _ => exact Or.inr (fun h => by cases h)
            | cons _ _ => exact Or.inl (fun h => by cases h)
          have hup_b : (g.segs.any fun s => reachFwdBool g s.id s.origin e.src) = true := by
            cases hb : g.segs.any fun s => reachFwdBool g s.id s.origin e.src with
            | true => rfl
            | false => exfalso; apply hnotnotup; rw [hb]; rfl
          have hup_p : ∃ s ∈ g.segs, ReachFwd (fwdEdges g) s.id s.origin e.src := by
            rcases (listAny_iff _ _).mp hup_b with ⟨s, hs, hrb⟩
            exact ⟨s, hs, (reachFwdBool_iff_reachFwd g s.id s.origin e.src).mp hrb⟩
          rcases hall e he hne hup_p with ⟨s, hs, hrf, ha⟩
          exact (listAny_iff _ _).mpr
            ⟨s, hs, (bool_and_iff _ _).mpr
              ⟨(reachFwdBool_iff_reachFwd g s.id s.origin e.src).mpr hrf, ha⟩⟩
  have h13 := checkGroupHierarchyAcyclic_iff g
  have h14 := checkDomainEdgesAcyclic_iff g
  constructor
  · intro hv
    rcases hv with ⟨⟨⟨⟨⟨⟨⟨⟨⟨⟨⟨⟨⟨c1, c2⟩, c3⟩, c4⟩, c5⟩, c6⟩, c7⟩, c8⟩, c9⟩, c10⟩, c11⟩, c12⟩, c13⟩, c14⟩
    have hc13 := h13.mp c13
    exact
      { nodeIdsUnique := h1.mp c1
        segIdsUnique := h2.mp c2
        colorUnique := h3.mp c3
        segOriginsValid := h4.mp c4
        segLensPos := h5.mp c5
        concreteEdgesValid := h6.mp c6
        sinkNoOwn := h7.mp c7
        sinkNoFwdOut := h8.mp c8
        sourceNoFwdIn := h9.mp c9
        fwdAcyclic := h10.mp c10
        filterRefsValid := h11.mp c11
        filterNonEmpty := h12.mp c12
        groupIdsUnique := hc13.1
        groupHierarchyAcyclic := hc13.2
        domainEdgesAcyclic := h14.mp c14 }
  · intro vg
    exact ⟨⟨⟨⟨⟨⟨⟨⟨⟨⟨⟨⟨⟨h1.mpr vg.nodeIdsUnique, h2.mpr vg.segIdsUnique⟩,
      h3.mpr vg.colorUnique⟩, h4.mpr vg.segOriginsValid⟩,
      h5.mpr vg.segLensPos⟩, h6.mpr vg.concreteEdgesValid⟩,
      h7.mpr vg.sinkNoOwn⟩, h8.mpr vg.sinkNoFwdOut⟩,
      h9.mpr vg.sourceNoFwdIn⟩, h10.mpr vg.fwdAcyclic⟩,
      h11.mpr vg.filterRefsValid⟩, h12.mpr vg.filterNonEmpty⟩,
      h13.mpr ⟨vg.groupIdsUnique, vg.groupHierarchyAcyclic⟩⟩,
      h14.mpr vg.domainEdgesAcyclic⟩

theorem verifySpec_acyclic (g : Graph) (hv : verifySpec g = true) :
    FwdAcyclic (fwdEdges g) :=
  ((verifySpec_iff_valid g).mp hv).fwdAcyclic

-- ============================================================
-- 9. 境界测试用例（#guard 即时校验）
-- ============================================================

def mkEdge (id src dst : String) (blocked : List SegId := []) (fb : Bool := false) : Edge :=
  { id := id, src := src, dst := dst, isFeedback := fb,
    blocked := blocked, allowed := [], isAbstractDomainFlow := false }

-- Case 1: source A -> source B -> sink D（违反 SourceNoFwdIn）
def case1Graph : Graph :=
  { nodes := [⟨"A", .source⟩, ⟨"B", .source⟩, ⟨"D", .sink⟩]
    edges := [mkEdge "e1" "A" "B", mkEdge "e2" "B" "D"]
    segs := [⟨"s1", "A", "#ff0000", 80⟩]
    groups := [] }

-- Case 2: 重复 SegId "s1"（违反 SegIdsUnique）
def case2Graph : Graph :=
  { nodes := [⟨"A", .source⟩, ⟨"C", .compute⟩, ⟨"D", .sink⟩]
    edges := [mkEdge "e1" "A" "C", mkEdge "e2" "C" "D"]
    segs := [⟨"s1", "A", "#ff0000", 80⟩, ⟨"s1", "A", "#00ff00", 80⟩]
    groups := [] }

-- Case 3: 重复 NodeId "A"（违反 NodeIdsUnique）
def case3Graph : Graph :=
  { nodes := [⟨"A", .source⟩, ⟨"A", .compute⟩, ⟨"D", .sink⟩]
    edges := [mkEdge "e1" "A" "D"]
    segs := [⟨"s1", "A", "#ff0000", 80⟩]
    groups := [] }

-- Case 4: C(compute) 产生 s1 -> D(sink)（合法）
def case4Graph : Graph :=
  { nodes := [⟨"C", .compute⟩, ⟨"D", .sink⟩]
    edges := [mkEdge "e1" "C" "D"]
    segs := [⟨"s1", "C", "#ff0000", 80⟩]
    groups := [] }

-- Case Diamond Blocked (单字段全被一条分支拦截 -> ERR_FILTER_EMPTY_PAYLOAD)
def gDiamondBlocked : Graph :=
  { nodes := [⟨"A", .source⟩, ⟨"C1", .compute⟩, ⟨"C2", .compute⟩, ⟨"D", .sink⟩]
    edges := [mkEdge "e1" "A" "C1", mkEdge "e2" "A" "C2",
              mkEdge "e3" "C1" "D" ["s1"], mkEdge "e4" "C2" "D"]
    segs := [⟨"s1", "A", "#ff0000", 80⟩]
    groups := [] }

-- Case Diamond 2 Segs (两字段互补过滤 -> 合法且 C1=160, D=160)
def gDiamond2Seg : Graph :=
  { nodes := [⟨"A", .source⟩, ⟨"C1", .compute⟩, ⟨"C2", .compute⟩, ⟨"D", .sink⟩]
    edges := [mkEdge "e1" "A" "C1", mkEdge "e2" "A" "C2",
              mkEdge "e3" "C1" "D" ["s1"], mkEdge "e4" "C2" "D" ["s2"]]
    segs := [⟨"s1", "A", "#ff0000", 80⟩, ⟨"s2", "A", "#0000ff", 80⟩]
    groups := [] }

-- Case Group Cycle (子域父子互相嵌套 -> ERR_GROUP_CYCLE)
def gGroupCycle : Graph :=
  { nodes := [⟨"C", .compute⟩, ⟨"D", .sink⟩]
    edges := [mkEdge "e1" "C" "D"]
    segs := [⟨"s1", "C", "#ff0000", 80⟩]
    groups := [⟨"g1", some "g2", ["C"]⟩, ⟨"g2", some "g1", ["D"]⟩] }

-- Case Domain Edge Cycle (抽象域前向实线成环 -> ERR_DOMAIN_EDGE_CYCLE)
def gDomainCycle : Graph :=
  { nodes := [⟨"C", .compute⟩, ⟨"D", .sink⟩]
    edges := [mkEdge "e1" "C" "D",
              { id := "de1", src := "g1", dst := "g2", isFeedback := false,
                blocked := [], allowed := [], isAbstractDomainFlow := true },
              { id := "de2", src := "g2", dst := "g1", isFeedback := false,
                blocked := [], allowed := [], isAbstractDomainFlow := true }]
    segs := [⟨"s1", "C", "#ff0000", 80⟩]
    groups := [⟨"g1", none, ["C"]⟩, ⟨"g2", none, ["D"]⟩] }

#guard verifySpec case1Graph = false
#guard checkSourceNoFwdIn case1Graph = false

#guard verifySpec case2Graph = false
#guard checkSegIdsUnique case2Graph = false

#guard verifySpec case3Graph = false
#guard checkNodeIdsUnique case3Graph = false

#guard verifySpec case4Graph = true
#guard weightAtExec case4Graph "D" = 80

#guard verifySpec gDiamondBlocked = false
#guard checkFilterNonEmpty gDiamondBlocked = false
#guard weightAtExec gDiamondBlocked "D" = 80

#guard verifySpec gDiamond2Seg = true
#guard weightAtExec gDiamond2Seg "C1" = 160
#guard weightAtExec gDiamond2Seg "D" = 160

#guard verifySpec gGroupCycle = false
#guard checkGroupHierarchyAcyclic gGroupCycle = false

#guard verifySpec gDomainCycle = false
#guard checkDomainEdgesAcyclic gDomainCycle = false

-- 连接反馈闭环边 D -> C 会自动标记 isFeedback := true
#guard match (connectEdgeExec case4Graph "fb1" "D" "C").edges with
       | e :: _ => e.isFeedback
       | [] => false

-- ============================================================
-- 10. 公理审计（全部仅依赖标准公理，绝无 sorryAx）
-- ============================================================

#print axioms visual_projection_never_collides
#print axioms canReachIn_iff
#print axioms connect_fwd_iff_exec
#print axioms connectEdgeExec_preserves_acyclic
#print axioms connectEdgeExec_preserves_sinkNoFwdOut
#print axioms feedback_keeps_phase1
#print axioms reachFwdBool_iff_reachFwd
#print axioms reachFwd_bellman_iff
#print axioms acyclic_no_self_reentry
#print axioms ownWeightExec_eq_ownWeight
#print axioms inWeightExec_eq_inWeight
#print axioms weightAtExec_eq_weightAt
#print axioms conservation
#print axioms trace_always_terminates
#print axioms verifySpec_iff_valid
#print axioms verifySpec_acyclic

end InfoFlowSpec
`;
