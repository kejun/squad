------------------------- MODULE RetryContention -------------------------
EXTENDS Naturals, FiniteSets

Read == "read"
Network == "network"
Lanes == {Read, Network}
Tickets == 0..2
Identities == Lanes \X Tickets

VARIABLES due, phase, attempt, grant, revoked, deniedStart, restarted, stale,
          fees, starts, settlements, unauthorizedStarts, ready, peerDone

vars == <<due, phase, attempt, grant, revoked, deniedStart, restarted, stale,
          fees, starts, settlements, unauthorizedStarts, ready, peerDone>>

Init == /\ due = FALSE
        /\ phase = [k \in Lanes |-> "waiting"]
        /\ attempt = [k \in Lanes |-> 0]
        /\ grant = TRUE
        /\ revoked = FALSE /\ deniedStart = FALSE /\ restarted = FALSE
        /\ stale = {}
        /\ fees = [k \in Lanes |-> 0]
        /\ starts = [ticket \in Identities |-> 0]
        /\ settlements = [ticket \in Identities |-> 0]
        /\ unauthorizedStarts = 0
        /\ ready = FALSE /\ peerDone = FALSE

Holders == {k \in Lanes : phase[k] \in {"claimed", "running"}}

ReachDeadline == /\ ~due /\ due' = TRUE
                 /\ UNCHANGED <<phase, attempt, grant, revoked, deniedStart, restarted, stale,
                                fees, starts, settlements, unauthorizedStarts, ready, peerDone>>

CanClaim(k) == due /\ phase[k] = "waiting" /\ Holders = {}

Claim(k) == /\ phase' = [phase EXCEPT ![k] = "claimed"]
            /\ attempt' = [attempt EXCEPT ![k] = @ + 1]
            /\ fees' = [fees EXCEPT ![k] = @ + (IF k = Read /\ attempt[k] > 0 THEN 0 ELSE 1)]
            /\ UNCHANGED <<due, grant, revoked, deniedStart, restarted, stale, starts,
                           settlements, unauthorizedStarts, ready, peerDone>>

ClaimRead == CanClaim(Read) /\ Claim(Read)
ClaimNetwork == CanClaim(Network) /\ Claim(Network)

RevokeRead == /\ phase[Read] = "claimed" /\ grant /\ ~revoked
              /\ grant' = FALSE /\ revoked' = TRUE
              /\ UNCHANGED <<due, phase, attempt, deniedStart, restarted, stale, fees,
                             starts, settlements, unauthorizedStarts, ready, peerDone>>

CheckRevokedStart == /\ phase[Read] = "claimed" /\ revoked /\ ~grant /\ ~deniedStart
                     /\ deniedStart' = TRUE
                     /\ UNCHANGED <<due, phase, attempt, grant, revoked, restarted, stale, fees,
                                    starts, settlements, unauthorizedStarts, ready, peerDone>>

RecoverRead == /\ phase[Read] = "claimed" /\ ~restarted
               /\ phase' = [phase EXCEPT ![Read] = "waiting"]
               /\ grant' = FALSE /\ restarted' = TRUE
               /\ UNCHANGED <<due, attempt, revoked, deniedStart, stale, fees,
                              starts, settlements, unauthorizedStarts, ready, peerDone>>

ApproveRead == /\ phase[Read] = "claimed" /\ ~grant
               /\ grant' = TRUE
               /\ UNCHANGED <<due, phase, attempt, revoked, deniedStart, restarted, stale, fees,
                              starts, settlements, unauthorizedStarts, ready, peerDone>>

Start(k) == /\ phase' = [phase EXCEPT ![k] = "running"]
            /\ starts' = [starts EXCEPT ![<<k, attempt[k]>>] = @ + 1]
            /\ unauthorizedStarts' = unauthorizedStarts + (IF k = Read /\ ~grant THEN 1 ELSE 0)
            /\ UNCHANGED <<due, attempt, grant, revoked, deniedStart, restarted, stale, fees,
                           settlements, ready, peerDone>>

StartRead == phase[Read] = "claimed" /\ grant /\ Start(Read)
StartNetwork == phase[Network] = "claimed" /\ Start(Network)

AcceptReceipt(k, ticket) == /\ ticket = attempt[k]
                            /\ phase' = [phase EXCEPT ![k] = "done"]
                            /\ settlements' = [settlements EXCEPT ![<<k, ticket>>] = @ + 1]
                            /\ ready' = (ready \/ k = Read)
                            /\ UNCHANGED <<due, attempt, grant, revoked, deniedStart, restarted, stale,
                                           fees, starts, unauthorizedStarts, peerDone>>

FinishRead == phase[Read] = "running" /\ (\E ticket \in Tickets : AcceptReceipt(Read, ticket))
FinishNetwork == phase[Network] = "running" /\ (\E ticket \in Tickets : AcceptReceipt(Network, ticket))

Replay(k, ticket) == /\ <<k, ticket>> \notin stale
                     /\ stale' = stale \cup {<<k, ticket>>}
                     /\ UNCHANGED <<due, phase, attempt, grant, revoked, deniedStart, restarted, fees,
                                    starts, settlements, unauthorizedStarts, ready, peerDone>>

ReplayOldRead == attempt[Read] > 0 /\ Replay(Read, 0)
ReplayInterruptedRead == attempt[Read] > 1 /\ Replay(Read, 1)
ReplayOldNetwork == attempt[Network] > 0 /\ Replay(Network, 0)

FinishPeer == /\ ready /\ phase[Network] = "done" /\ ~peerDone
              /\ peerDone' = TRUE
              /\ UNCHANGED <<due, phase, attempt, grant, revoked, deniedStart, restarted, stale,
                             fees, starts, settlements, unauthorizedStarts, ready>>

Next == ReachDeadline \/ ClaimRead \/ ClaimNetwork \/ RevokeRead \/ CheckRevokedStart
        \/ RecoverRead \/ ApproveRead \/ StartRead \/ StartNetwork \/ FinishRead \/ FinishNetwork
        \/ ReplayOldRead \/ ReplayInterruptedRead \/ ReplayOldNetwork \/ FinishPeer

Spec == /\ Init /\ [][Next]_vars
        /\ WF_vars(ReachDeadline) /\ WF_vars(ClaimRead) /\ WF_vars(ClaimNetwork)
        /\ WF_vars(StartRead) /\ WF_vars(StartNetwork) /\ WF_vars(FinishRead) /\ WF_vars(FinishNetwork)
        /\ WF_vars(FinishPeer)

TypeOK == /\ due \in BOOLEAN /\ grant \in BOOLEAN /\ revoked \in BOOLEAN
          /\ deniedStart \in BOOLEAN /\ restarted \in BOOLEAN /\ stale \subseteq Identities
          /\ ready \in BOOLEAN /\ peerDone \in BOOLEAN /\ unauthorizedStarts \in 0..2
          /\ phase \in [Lanes -> {"waiting", "claimed", "running", "done"}]
          /\ attempt \in [Lanes -> Tickets] /\ attempt[Network] \in 0..1
          /\ fees \in [Lanes -> 0..2]
          /\ starts \in [Identities -> 0..2] /\ settlements \in [Identities -> 0..2]

SingleSlot == /\ Cardinality(Holders) <= 1 /\ (~due => Holders = {})
AuthorizedStart == unauthorizedStarts = 0
RetryAccounting == /\ fees[Read] = (IF attempt[Read] = 0 THEN 0 ELSE 1)
                   /\ fees[Network] = attempt[Network]
UniqueExecution == \A ticket \in Identities : settlements[ticket] <= starts[ticket] /\ starts[ticket] <= 1
NoStaleSettlement == \A k \in Lanes, ticket \in Tickets : ticket < attempt[k] => settlements[<<k, ticket>>] = 0
SharedReadiness == /\ ready = (phase[Read] = "done")
                   /\ (peerDone => ready /\ phase[Network] = "done")

\* Approval is environmental. An indefinitely denied claim may keep its slot.
\* The first property requires eventually stable approval; the second requires
\* eventually no indefinitely denied read claimant occupying the only slot.
AuthorizedProgress == (<>[] grant) => <>peerDone
NetworkProgress == (<>[](grant \/ phase[Read] # "claimed")) => <>(phase[Network] = "done")

NeverContended == ~(due /\ Cardinality(Holders) = 1 /\ \E k \in Lanes : phase[k] = "waiting")
NeverDeniedStart == ~deniedStart
NeverReplayedAfterRestart == ~(restarted /\ <<Read, 1>> \in stale)
NeverSamePathPeer == ~peerDone
=============================================================================
