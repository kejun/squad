------------------------------- MODULE PiDurable -------------------------------
EXTENDS Naturals
CONSTANT Mutation

\* One saved intent, one delivery key and a previously armed deadline. A live
\* Pi task is a ticket to ask TeamEngine, never an execution permit.
VARIABLES mode, host, ticket, work, armed, starts, permitStarts, matched
vars == <<mode, host, ticket, work, armed, starts, permitStarts, matched>>
Online == host \in {"first", "restored"}
Active == work \in {"pending", "claimed", "running"}
Init == /\ mode \in {"read", "write"} /\ host = "first"
        /\ ticket = "empty" /\ work = "pending" /\ armed = TRUE
        /\ starts = 0 /\ permitStarts = 0 /\ matched = FALSE

\* The lookup and creation are one Pi commit. "orphan" still owns the same
\* key, but after restart the old execution callback is gone.
Ticket(next) == /\ ticket' = next
                /\ UNCHANGED <<mode, host, work, armed, starts, permitStarts, matched>>
Admit == Online /\ work = "pending" /\ ticket = "empty" /\ Ticket("live")
Duplicate == /\ Online /\ ticket # "empty"
             /\ Ticket(IF Mutation = "forgetKey" THEN "double" ELSE ticket)
Bind == /\ Online /\ work = "pending" /\ ticket \in {"live", "orphan"}
        /\ Ticket("bound")
Retire == /\ Online /\ ticket # "empty"
          /\ (~Active \/ ticket \in {"orphan", "finishing"}) /\ Ticket("empty")

Business(next) == /\ Online /\ work' = next
                  /\ UNCHANGED <<mode, host, ticket, armed, starts, permitStarts, matched>>
Claim == ticket = "bound" /\ work = "pending" /\ Business("claimed")
\* Ghost counters separate calls from committed one-use execution permits.
Start == /\ Online /\ ticket = "bound" /\ work = "claimed"
         /\ work' = "running" /\ starts' = starts + 1 /\ permitStarts' = permitStarts + 1
         /\ UNCHANGED <<mode, host, ticket, armed, matched>>
OrphanCall == /\ Mutation = "trustOrphan" /\ ticket = "orphan" /\ Online
              /\ starts' = starts + 1
              /\ UNCHANGED <<mode, host, ticket, work, armed, permitStarts, matched>>
OK == work = "running" /\ Business("done")
Fail == work = "running" /\ mode = "read" /\ Business("failed")
Timeout == work = "running" /\ mode = "read" /\ Business("timeout")
Unknown == work = "running" /\ mode = "write" /\ Business("uncertain")
Cancelled == Active /\ Business("stopped")
\* One transient retry within budget. Pi releases its memo separately.
Retry == /\ Online /\ mode = "read" /\ work = "running" /\ starts = 1
         /\ work' = "pending" /\ ticket' = "finishing"
         /\ UNCHANGED <<mode, host, armed, starts, permitStarts, matched>>

\* One process loss or storage fault. Recovery precedes further dispatch.
Offline(reason) == /\ host = "first" /\ host' = reason
                   /\ UNCHANGED <<mode, ticket, work, armed, starts, permitStarts, matched>>
Crash == Offline("down")
StorageFailure == Offline("fault")
Reopen == /\ ~Online /\ host' = "restored"
          /\ ticket' = IF ticket = "empty" THEN "empty" ELSE "orphan"
          /\ work' = IF work \in {"claimed", "running"}
                      THEN IF mode = "write" /\ Mutation # "replayWrite"
                           THEN "uncertain" ELSE "pending"
                      ELSE work
          /\ UNCHANGED <<mode, armed, starts, permitStarts, matched>>
\* Lookup may find no evidence forever, a stale receipt, or an exact match.
NoReceipt == Online /\ work = "uncertain" /\ UNCHANGED vars
Lookup(same) == /\ Online /\ work = "uncertain" /\ matched' = same
                /\ work' = IF same \/ Mutation = "trustForeign" THEN "confirmed" ELSE work
                /\ UNCHANGED <<mode, host, ticket, armed, starts, permitStarts>>
Foreign == Lookup(FALSE)
Confirm == Lookup(TRUE)
Wake == /\ Online /\ armed /\ Mutation # "loseWake" /\ armed' = FALSE
        /\ starts' = IF work = "stopped" /\ Mutation = "wakeStarts" THEN starts + 1 ELSE starts
        /\ UNCHANGED <<mode, host, ticket, work, permitStarts, matched>>

Advance == Admit \/ Bind \/ Retire \/ Claim \/ Start \/ OK \/ Fail \/ Timeout \/ Unknown \/ Retry
Next == Advance \/ Duplicate \/ Crash \/ StorageFailure \/ Reopen \/ Cancelled \/ Wake
        \/ NoReceipt \/ Foreign \/ Confirm \/ OrphanCall \/ (~Active /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars /\ WF_vars(Advance) /\ WF_vars(Reopen) /\ WF_vars(Wake)
UniqueTicket == ticket \in {"empty", "live", "bound", "finishing", "orphan"}
PermitRequired == starts = permitStarts
NoBlindReplay == mode = "write" => starts <= 1
ReceiptBound == work = "confirmed" => matched
\* Progress ends at a safe wait. A matching provider receipt is not assumed.
Progress == <>[](Online /\ ~Active /\ ticket = "empty" /\ ~armed)
=============================================================================
