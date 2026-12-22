---- MODULE voice-state ----
VARIABLES asleep, take, turn, tool, asking, voice, helper, worker, player, micOpen
vars == <<asleep, take, turn, tool, asking, voice, helper, worker, player, micOpen>>
\* Left of worker: what Hydra believes. worker, player, micOpen: what is really happening.
Init == /\ asleep = FALSE /\ take = FALSE /\ turn = "none" /\ tool = FALSE /\ asking = FALSE /\ voice = "silent"
        /\ helper = TRUE /\ worker = "idle" /\ player = "off" /\ micOpen = FALSE
Calm == take' = FALSE /\ turn' = "none" /\ tool' = FALSE /\ asking' = FALSE /\ voice' = "silent" /\ worker' = "idle" /\ player' = "off" /\ micOpen' = FALSE

Sleep == ~asleep /\ asleep' = TRUE /\ Calm /\ UNCHANGED helper
Wake == asleep /\ asleep' = FALSE /\ UNCHANGED <<take, turn, tool, asking, voice, helper, worker, player, micOpen>>
Stop == ~asleep /\ Calm /\ UNCHANGED <<asleep, helper>>

StartTalking == /\ ~asleep /\ helper /\ ~take /\ take' = TRUE /\ micOpen' = TRUE
                /\ voice' = (IF voice = "speaking" THEN "held" ELSE voice)
                /\ player' = (IF player = "on" THEN "paused" ELSE player)
                /\ UNCHANGED <<asleep, turn, tool, asking, helper, worker>>
\* Words over a finished turn cut the reply and start a new turn. Words during a turn join it.
SaidWords == /\ take /\ micOpen /\ take' = FALSE /\ micOpen' = FALSE
             /\ IF asking THEN /\ asking' = FALSE /\ UNCHANGED <<turn, tool, worker>>
                                /\ voice' = (IF voice = "held" THEN "speaking" ELSE voice)
                                /\ player' = (IF player = "paused" THEN "on" ELSE player)
                ELSE /\ asking' = asking
                     /\ IF turn = "none" THEN turn' = "running" /\ worker' = "busy" /\ tool' = FALSE /\ voice' = "silent" /\ player' = "off"
                        ELSE /\ UNCHANGED <<turn, tool, worker>>
                             /\ voice' = (IF voice = "held" THEN "speaking" ELSE voice)
                             /\ player' = (IF player = "paused" THEN "on" ELSE player)
             /\ UNCHANGED <<asleep, helper>>
SaidNothing == /\ take /\ micOpen /\ take' = FALSE /\ micOpen' = FALSE
               /\ voice' = (IF voice = "held" THEN "speaking" ELSE voice)
               /\ player' = (IF player = "paused" THEN "on" ELSE player)
               /\ UNCHANGED <<asleep, turn, tool, asking, helper, worker>>

ToolStarts == turn = "running" /\ worker = "busy" /\ ~tool /\ tool' = TRUE /\ UNCHANGED <<asleep, take, turn, asking, voice, helper, worker, player, micOpen>>
ToolEnds == tool /\ worker = "busy" /\ tool' = FALSE /\ UNCHANGED <<asleep, take, turn, asking, voice, helper, worker, player, micOpen>>
NeedsYes == turn = "running" /\ worker = "busy" /\ ~asking /\ asking' = TRUE /\ UNCHANGED <<asleep, take, turn, tool, voice, helper, worker, player, micOpen>>
YesExpires == asking /\ asking' = FALSE /\ UNCHANGED <<asleep, take, turn, tool, voice, helper, worker, player, micOpen>>
Speaks == /\ turn = "running" /\ worker = "busy" /\ player = "off"
          /\ voice' = (IF take THEN "held" ELSE "speaking") /\ player' = (IF take THEN "paused" ELSE "on")
          /\ UNCHANGED <<asleep, take, turn, tool, asking, helper, worker, micOpen>>
SpeechEnds == player = "on" /\ player' = "off" /\ voice' = "silent" /\ UNCHANGED <<asleep, take, turn, tool, asking, helper, worker, micOpen>>
TurnEnds == turn = "running" /\ worker = "busy" /\ ~asking /\ turn' = "none" /\ worker' = "idle" /\ tool' = FALSE /\ asking' = FALSE
            /\ UNCHANGED <<asleep, take, voice, helper, player, micOpen>>

HelperDies == helper /\ helper' = FALSE /\ take' = FALSE /\ micOpen' = FALSE /\ player' = "off"
              /\ voice' = (IF voice = "held" THEN "speaking" ELSE voice) /\ UNCHANGED <<asleep, turn, tool, asking, worker>>
HelperBack == ~helper /\ helper' = TRUE /\ UNCHANGED <<asleep, take, turn, tool, asking, voice, worker, player, micOpen>>
WorkerHangs == worker = "busy" /\ worker' = "hung" /\ UNCHANGED <<asleep, take, turn, tool, asking, voice, helper, player, micOpen>>
TakeEndLost == take /\ micOpen /\ micOpen' = FALSE /\ UNCHANGED <<asleep, take, turn, tool, asking, voice, helper, worker, player>>
AudioEndLost == player = "on" /\ player' = "off" /\ UNCHANGED <<asleep, take, turn, tool, asking, voice, helper, worker, micOpen>>

FixTake == /\ take /\ ~micOpen /\ take' = FALSE /\ voice' = (IF voice = "held" THEN "speaking" ELSE voice)
           /\ player' = (IF player = "paused" THEN "on" ELSE player) /\ UNCHANGED <<asleep, turn, tool, asking, helper, worker, micOpen>>
FixPlayback == voice = "speaking" /\ player = "off" /\ voice' = "silent" /\ UNCHANGED <<asleep, take, turn, tool, asking, helper, worker, player, micOpen>>
FixStall == turn = "running" /\ worker = "hung" /\ turn' = "none" /\ worker' = "idle" /\ tool' = FALSE /\ asking' = FALSE
            /\ UNCHANGED <<asleep, take, voice, helper, player, micOpen>>

Next == Sleep \/ Wake \/ Stop \/ StartTalking \/ SaidWords \/ SaidNothing \/ ToolStarts \/ ToolEnds \/ NeedsYes \/ YesExpires
        \/ Speaks \/ SpeechEnds \/ TurnEnds \/ HelperDies \/ HelperBack \/ WorkerHangs \/ TakeEndLost \/ AudioEndLost
        \/ FixTake \/ FixPlayback \/ FixStall
Spec == Init /\ [][Next]_vars /\ WF_vars(FixTake) /\ WF_vars(FixPlayback) /\ WF_vars(FixStall) /\ WF_vars(HelperBack)
        /\ SF_vars(TurnEnds) /\ WF_vars(SpeechEnds) /\ WF_vars(YesExpires) /\ SF_vars(SaidNothing)

NeverTalksOverYou == ~(micOpen /\ player = "on")
SaysWhatItDoes == (micOpen => take) /\ (player = "on" => voice = "speaking")
AsleepIsQuiet == asleep => (~take /\ ~micOpen /\ player = "off" /\ worker = "idle" /\ ~asking)
AsksOnlyInATurn == asking => turn = "running"
HeldOnlyWhileYouTalk == (voice = "held") => take
TurnsEnd == (turn = "running") ~> (turn = "none")
TakesEnd == take ~> ~take
VoiceComesBack == (voice = "held") ~> (voice # "held")
====
