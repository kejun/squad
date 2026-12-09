----------------------- MODULE CollaborativePublication -----------------------
EXTENDS Naturals, TLC
CONSTANT Mutation
VARIABLES phase, candidate, approval, published, visible, staleAccepted
vars == <<phase, candidate, approval, published, visible, staleAccepted>>

\* Initial owner, checking, owner revision, ended.
Init == /\ phase = 0 /\ candidate = 0 /\ approval = 0 /\ published = 0
        /\ visible = FALSE /\ staleAccepted = FALSE

Submit == /\ phase \in {0, 2}
          /\ phase' = 1 /\ candidate' = candidate + 1
          /\ UNCHANGED <<approval, published, visible, staleAccepted>>

Pass == /\ phase = 1
        /\ phase' = 3 /\ approval' = candidate /\ published' = candidate /\ visible' = TRUE
        /\ UNCHANGED <<candidate, staleAccepted>>

Fail == /\ phase = 1
        /\ phase' = IF candidate = 1 THEN 2 ELSE 3
        /\ UNCHANGED <<candidate, approval, published, visible, staleAccepted>>

Stale == /\ phase = 1
         /\ IF Mutation = "accept-stale-review" THEN
              /\ phase' = 3 /\ approval' = candidate /\ published' = candidate
              /\ visible' = TRUE /\ staleAccepted' = TRUE
              /\ UNCHANGED candidate
            ELSE UNCHANGED vars

LoseReview == /\ phase = 1 /\ phase' = 3
              /\ UNCHANGED <<candidate, approval, published, visible, staleAccepted>>

Stop == /\ phase # 3 /\ phase' = 3
        /\ visible' = (Mutation = "expose-private-candidate" /\ candidate # 0)
        /\ UNCHANGED <<candidate, approval, published, staleAccepted>>

Duplicate == /\ phase = 3 /\ UNCHANGED vars
Next == Submit \/ Pass \/ Fail \/ Stale \/ LoseReview \/ Stop \/ Duplicate
Spec == Init /\ [][Next]_vars /\ WF_vars(Submit) /\ WF_vars(Pass)

TypeOK == /\ phase \in 0..3 /\ candidate \in 0..2 /\ approval \in 0..2 /\ published \in 0..2
          /\ visible \in BOOLEAN /\ staleAccepted \in BOOLEAN
CurrentReview == ~staleAccepted /\ (published # 0 => published = approval /\ approval = candidate)
PrivateUntilApproved == visible <=> published # 0
OneRevision == phase = 2 => candidate = 1
Progress == (phase \in {1, 2}) ~> (phase = 3)

NeverPublished == published = 0
NeverResubmitted == candidate < 2
NeverKeptPrivate == phase # 3 \/ published # 0
=============================================================================
