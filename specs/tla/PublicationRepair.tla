-------------------------- MODULE PublicationRepair --------------------------
EXTENDS Naturals, Sequences
CONSTANTS SameLimit, TotalLimit, Mutation
\* One owner revising one rejected publication. Each fresh invalid response
\* either repeats the last diagnostic or changes it. History is a ghost log.
VARIABLES phase, attempt, last, streak, total, grants, history
vars == <<phase, attempt, last, streak, total, grants, history>>
Open == phase = "revision"
Init == /\ phase = "revision" /\ attempt = 1
        /\ last = 0 /\ streak = 0 /\ total = 0 /\ grants = 0 /\ history = <<>>

Fail ==
    /\ Open
    /\ \E field \in {1,2} :
        /\ history' = Append(history, field)
        /\ last' = field /\ streak' = IF field = last THEN streak + 1 ELSE 1
        /\ total' = total + 1
        /\ LET stop == (streak' >= SameLimit /\ Mutation # "skipSame")
                       \/ (total' >= TotalLimit /\ Mutation # "skipTotal")
           IN /\ phase' = IF stop THEN "limited" ELSE phase
              /\ grants' = IF stop THEN grants ELSE grants + 1
    /\ UNCHANGED attempt

Recover ==
    /\ Open /\ attempt = 1 /\ attempt' = 2
    /\ IF Mutation = "reset" THEN /\ total' = 0 /\ streak' = 0 /\ last' = 0
       ELSE UNCHANGED <<total,streak,last>>
    /\ UNCHANGED <<phase,grants,history>>

Ignore(mutant) == /\ grants' = IF Mutation = mutant THEN grants + 1 ELSE grants
                  /\ UNCHANGED <<phase,attempt,last,streak,total,history>>
Duplicate == /\ total > 0 /\ Ignore("replay")
Stale == /\ attempt = 2 /\ Ignore("late")
Close == Open /\ UNCHANGED <<attempt,last,streak,total,grants,history>>
OK == Close /\ phase' = "review"
Unknown == Close /\ phase' = "uncertain"
Cancelled == Close /\ phase' = "cancelled"
Timeout == Close /\ phase' = "expired"
Advance == Fail \/ OK \/ Unknown \/ Cancelled \/ Timeout
Next == Advance \/ Recover \/ Stale \/ Duplicate \/ (~Open /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars /\ WF_vars(Advance)

\* Independently determine the threshold from the accepted diagnostic history.
SameRun == Len(history) >= SameLimit /\
           \A i \in 1..SameLimit : history[Len(history) - i + 1] = history[Len(history)]
AtLimit == SameRun \/ Len(history) >= TotalLimit
Accounting == /\ total = Len(history)
              /\ grants = IF phase = "limited" THEN total - 1 ELSE total
              /\ grants < TotalLimit
              /\ IF total = 0 THEN last = 0 /\ streak = 0
                 ELSE /\ streak \in 1..total
                      /\ \A i \in 1..streak : history[total - i + 1] = last
                      /\ streak < total => history[total - streak] # last
Bounded == (phase = "limited") <=> AtLimit
Progress == Open ~> ~Open
=============================================================================
