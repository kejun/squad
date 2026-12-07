------------------------ MODULE ReadPrerequisite ------------------------
EXTENDS Naturals

VARIABLES phase, ordinary, retries, recovered, recoveredClaim, earlyChecked,
          due, peerAdmitted, otherAdmitted, exhaustedPeer

vars == <<phase, ordinary, retries, recovered, recoveredClaim, earlyChecked,
          due, peerAdmitted, otherAdmitted, exhaustedPeer>>

\* One map round has a pilot and one queued peer on its path, plus a
\* partition on a different account. Init ends at the pilot's first LOCAL_STARTED.
\* Phase 1 has a settled wait receipt; phase 2 has released the model slot.
\* Phases 3-6 track the due work claim and the probe's request, claim, and start.
\* Phase 7 is a ready receipt; phase 8 is a second device authorization failure.
\* Each advancing edge represents one production transaction. Clock is abstracted
\* to the before/due distinction; DueClaim passes the due timestamp to CLAIM.
Init == /\ phase = 0 /\ ordinary = 0 /\ retries = 0
        /\ recovered = FALSE /\ recoveredClaim = FALSE /\ earlyChecked = FALSE
        /\ due = FALSE /\ peerAdmitted = FALSE /\ otherAdmitted = TRUE /\ exhaustedPeer = FALSE

RecordWait == /\ phase = 0 /\ phase' = 1
              /\ UNCHANGED <<ordinary, retries, recovered, recoveredClaim, earlyChecked,
                             due, peerAdmitted, otherAdmitted, exhaustedPeer>>

Defer == /\ phase = 1 /\ phase' = 2
         /\ UNCHANGED <<ordinary, retries, recovered, recoveredClaim, earlyChecked,
                        due, peerAdmitted, otherAdmitted, exhaustedPeer>>

CheckEarly == /\ phase = 2 /\ ~due /\ ~earlyChecked
              /\ earlyChecked' = TRUE
              /\ UNCHANGED <<phase, ordinary, retries, recovered, recoveredClaim,
                             due, peerAdmitted, otherAdmitted, exhaustedPeer>>

RecoverWaiting == /\ phase = 2 /\ ~due /\ ~recovered
                  /\ recovered' = TRUE
                  /\ UNCHANGED <<phase, ordinary, retries, recoveredClaim, earlyChecked,
                                 due, peerAdmitted, otherAdmitted, exhaustedPeer>>

DueClaim == /\ phase = 2 /\ phase' = 3 /\ due' = TRUE
            /\ retries' = 1 /\ ordinary' = ordinary + (IF retries = 0 THEN 1 ELSE 0)
            /\ UNCHANGED <<recovered, recoveredClaim, earlyChecked,
                           peerAdmitted, otherAdmitted, exhaustedPeer>>

RecoverClaim == /\ phase = 3 /\ ~recovered
                /\ phase' = 2 /\ recovered' = TRUE /\ recoveredClaim' = TRUE
                /\ UNCHANGED <<ordinary, retries, earlyChecked,
                               due, peerAdmitted, otherAdmitted, exhaustedPeer>>

ProbeRequest == /\ phase = 3 /\ phase' = 4
                /\ UNCHANGED <<ordinary, retries, recovered, recoveredClaim, earlyChecked,
                               due, peerAdmitted, otherAdmitted, exhaustedPeer>>

ProbeLocalClaim == /\ phase = 4 /\ phase' = 5 /\ ordinary' = ordinary + 1
                   /\ UNCHANGED <<retries, recovered, recoveredClaim, earlyChecked,
                                  due, peerAdmitted, otherAdmitted, exhaustedPeer>>

ProbeStarted == /\ phase = 5 /\ phase' = 6
                /\ UNCHANGED <<ordinary, retries, recovered, recoveredClaim, earlyChecked,
                               due, peerAdmitted, otherAdmitted, exhaustedPeer>>

ReadyReceipt == /\ phase = 6 /\ phase' = 7 /\ peerAdmitted' = TRUE
                /\ UNCHANGED <<ordinary, retries, recovered, recoveredClaim, earlyChecked,
                               due, otherAdmitted, exhaustedPeer>>

ExhaustedReceipt == /\ phase = 6 /\ phase' = 8 /\ exhaustedPeer' = TRUE
                    /\ UNCHANGED <<ordinary, retries, recovered, recoveredClaim, earlyChecked,
                                   due, peerAdmitted, otherAdmitted>>

Next == RecordWait \/ Defer \/ CheckEarly \/ RecoverWaiting \/ DueClaim \/ RecoverClaim
        \/ ProbeRequest \/ ProbeLocalClaim \/ ProbeStarted \/ ReadyReceipt \/ ExhaustedReceipt
Spec == Init /\ [][Next]_vars

TypeOK == /\ phase \in 0..8 /\ ordinary \in 0..2 /\ retries \in 0..1
          /\ recovered \in BOOLEAN /\ recoveredClaim \in BOOLEAN /\ earlyChecked \in BOOLEAN
          /\ due \in BOOLEAN /\ peerAdmitted \in BOOLEAN /\ otherAdmitted \in BOOLEAN
          /\ exhaustedPeer \in BOOLEAN
ReadRetryAccounting == /\ ordinary = retries + (IF phase >= 5 THEN 1 ELSE 0)
                       /\ (phase >= 3 \/ recoveredClaim) => retries = 1
                       /\ recoveredClaim => recovered
ReadPathIsolation == /\ otherAdmitted /\ peerAdmitted = (phase = 7) /\ exhaustedPeer = (phase = 8)
ReadRetryNotBeforeDue == /\ (phase >= 3 \/ retries > 0) => due
                         /\ ~due => ordinary = 0

NeverDeferred == phase # 2
NeverRecoveredProbe == ~(recoveredClaim /\ phase = 3 /\ retries = 1)
NeverReady == phase # 7
NeverExhausted == phase # 8
=============================================================================
