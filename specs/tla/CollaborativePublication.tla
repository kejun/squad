----------------------- MODULE CollaborativePublication -----------------------
EXTENDS Naturals, TLC
CONSTANT Mutation
VARIABLES phase, candidate, reviewVersion, handoff, approval, published,
          visible, staleAccepted, closeout, gapOnly, checks, continued
vars == <<phase, candidate, reviewVersion, handoff, approval, published,
          visible, staleAccepted, closeout, gapOnly, checks, continued>>

\* Phases 0 initial owner, 1 independent check, 2 automatic revision, 3 closed,
\* 4 technical partial, 5 substantive partial, 6 manual revision, 7 same-draft recheck.
Checking == phase \in {1, 7}
Closed == phase \in {3, 4, 5}
CheckLimit == 4

Init == /\ phase = 0 /\ candidate = 0 /\ reviewVersion = 0 /\ handoff = 0
        /\ approval = 0 /\ published = 0 /\ visible = FALSE /\ staleAccepted = FALSE
        /\ closeout = FALSE /\ gapOnly = FALSE /\ checks = 0 /\ continued = FALSE

Submit == /\ phase \in {0, 2, 6} /\ checks < CheckLimit
          /\ phase' = 1 /\ candidate' = candidate + 1 /\ reviewVersion' = candidate'
          /\ checks' = checks + 1 /\ handoff' = 0 /\ closeout' = FALSE /\ gapOnly' = FALSE
          /\ UNCHANGED <<approval, published, visible, staleAccepted, continued>>

Pass == /\ Checking
        /\ phase' = 3 /\ approval' = candidate /\ published' = candidate /\ visible' = TRUE
        /\ UNCHANGED <<candidate, reviewVersion, handoff, staleAccepted, closeout, gapOnly, checks, continued>>

ReviewFindings(technical) ==
        /\ LET canRevise == candidate = 1 /\ checks < CheckLimit
               revise == canRevise /\ (~technical \/ Mutation = "revise-on-tool-gap")
           IN /\ phase' = IF revise THEN 2 ELSE IF technical THEN 4 ELSE 5
              /\ handoff' = IF revise /\ Mutation # "drop-revision-handoff" THEN candidate ELSE 0
        /\ gapOnly' = technical
        /\ UNCHANGED <<candidate, reviewVersion, approval, published, visible, staleAccepted, closeout, checks, continued>>
Fail == /\ Checking /\ ReviewFindings(FALSE)
Unverified == /\ Checking /\ ReviewFindings(closeout)

RejectTool == /\ Checking /\ ~closeout /\ checks < CheckLimit
              /\ closeout' = TRUE /\ checks' = checks + 1
              /\ UNCHANGED <<phase, candidate, reviewVersion, handoff, approval, published, visible, staleAccepted, gapOnly, continued>>

ExtraRequest == /\ phase = 1 /\ candidate = 1 /\ ~closeout /\ checks = 1
                /\ checks' = checks + 1
                /\ UNCHANGED <<phase, candidate, reviewVersion, handoff, approval, published, visible, staleAccepted, closeout, gapOnly, continued>>

Stale == /\ Checking
         /\ IF Mutation = "accept-stale-review" THEN
              /\ phase' = 3 /\ approval' = candidate /\ published' = candidate /\ visible' = TRUE /\ staleAccepted' = TRUE
              /\ UNCHANGED <<candidate, reviewVersion, handoff, closeout, gapOnly, checks, continued>>
            ELSE UNCHANGED vars

LoseReview == /\ Checking /\ phase' = 4
              /\ UNCHANGED <<candidate, reviewVersion, handoff, approval, published, visible, staleAccepted, closeout, gapOnly, checks, continued>>

ContinueReview == /\ phase = 4 /\ ~continued
                  /\ IF checks < CheckLimit \/ Mutation = "admit-exhausted-recheck" THEN
                       /\ phase' = 7 /\ continued' = TRUE /\ checks' = checks + 1
                       /\ reviewVersion' = IF Mutation = "misroute-technical-review" THEN 0 ELSE candidate
                       /\ closeout' = FALSE /\ gapOnly' = FALSE
                       /\ UNCHANGED <<candidate, handoff, approval, published, visible, staleAccepted>>
                     ELSE UNCHANGED vars

ContinueOwner == /\ phase = 5 /\ ~continued /\ checks < CheckLimit
                 /\ phase' = 6 /\ continued' = TRUE
                 /\ handoff' = IF Mutation = "drop-revision-handoff" THEN 0 ELSE candidate
                 /\ UNCHANGED <<candidate, reviewVersion, approval, published, visible, staleAccepted, closeout, gapOnly, checks>>

Stop == /\ ~Closed /\ phase' = 3 /\ handoff' = 0
        /\ visible' = (Mutation = "expose-private-candidate" /\ candidate # 0)
        /\ UNCHANGED <<candidate, reviewVersion, approval, published, staleAccepted, closeout, gapOnly, checks, continued>>

Duplicate == /\ Closed /\ UNCHANGED vars
Next == Submit \/ Pass \/ Fail \/ RejectTool \/ Unverified \/ ExtraRequest \/ Stale
        \/ LoseReview \/ ContinueReview \/ ContinueOwner \/ Stop \/ Duplicate
Spec == Init /\ [][Next]_vars /\ WF_vars(Submit) /\ WF_vars(Pass)

TypeOK == /\ phase \in 0..7 /\ candidate \in 0..3 /\ reviewVersion \in 0..3 /\ handoff \in 0..3
          /\ approval \in 0..3 /\ published \in 0..3 /\ checks \in 0..(CheckLimit + 1)
          /\ visible \in BOOLEAN /\ staleAccepted \in BOOLEAN /\ closeout \in BOOLEAN /\ gapOnly \in BOOLEAN /\ continued \in BOOLEAN
CurrentReview == ~staleAccepted /\ (published # 0 => published = approval /\ approval = candidate)
PrivateUntilApproved == visible <=> published # 0
OneRevision == phase = 2 => candidate = 1
RetainUnverifiedDraft == gapOnly => phase = 4 /\ ~visible /\ approval = 0
RevisionHandoff == phase \in {2, 6} => handoff = candidate
SameDraftRecheck == phase = 7 => reviewVersion = candidate
CheckBudget == checks <= CheckLimit
Progress == (Checking \/ phase \in {2,6}) ~> Closed

NeverRetainedToolGap == ~gapOnly
NeverPublished == published = 0
NeverResubmitted == candidate < 2
NeverKeptPrivate == ~Closed \/ published # 0
NeverManualRevision == phase # 6
NeverSameDraftRecheck == phase # 7
NeverExhaustedTechnical == ~(phase = 4 /\ ~continued /\ checks = CheckLimit)
=============================================================================
