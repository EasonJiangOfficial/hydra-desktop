---- MODULE VoiceState ----
VARIABLES asleep, take, call, words, old, turn, tool, asking, voice, helper, worker, player, micOpen
vars == <<asleep, take, call, words, old, turn, tool, asking, voice, helper, worker, player, micOpen>>
mic == <<take, call, words, old>>
\* call: an open call, whose microphone waits for the next words. words: some were heard. old: the time limit passed.
\* Left of worker: what Hydra believes. worker, player, micOpen: what is really happening.
Init == /\ asleep = FALSE /\ take = FALSE /\ call = FALSE /\ words = FALSE /\ old = FALSE /\ turn = "none" /\ tool = FALSE /\ asking = FALSE /\ voice = "silent"
        /\ helper = TRUE /\ worker = "idle" /\ player = "off" /\ micOpen = FALSE
NoTake == take' = FALSE /\ call' = FALSE /\ words' = FALSE /\ old' = FALSE
Calm == NoTake /\ turn' = "none" /\ tool' = FALSE /\ asking' = FALSE /\ voice' = "silent" /\ worker' = "idle" /\ player' = "off" /\ micOpen' = FALSE

Sleep == ~asleep /\ asleep' = TRUE /\ Calm /\ UNCHANGED helper
Wake == asleep /\ asleep' = FALSE /\ UNCHANGED <<mic, turn, tool, asking, voice, helper, worker, player, micOpen>>
Stop == ~asleep /\ Calm /\ UNCHANGED <<asleep, helper>>

QuietCall == call /\ ~words /\ voice # "held"
StartTalking == /\ ~asleep /\ helper /\ (~take \/ (QuietCall /\ ~micOpen)) /\ take' = TRUE /\ call' \in BOOLEAN /\ words' = FALSE /\ old' = FALSE /\ micOpen' = TRUE
                /\ voice' = (IF voice = "speaking" THEN "held" ELSE voice)
                /\ player' = (IF player = "on" THEN "paused" ELSE player)
                /\ UNCHANGED <<asleep, turn, tool, asking, helper, worker>>
\* Words over a finished turn cut the reply and start a new turn. Words during a turn join it.
SaidWords == /\ take /\ micOpen /\ words /\ NoTake /\ micOpen' = FALSE
             /\ IF asking THEN /\ asking' = FALSE /\ UNCHANGED <<turn, tool, worker>>
                                /\ voice' = (IF voice = "held" THEN "speaking" ELSE voice)
                                /\ player' = (IF player = "paused" THEN "on" ELSE player)
                ELSE /\ asking' = asking
                     /\ IF turn = "none" THEN turn' = "running" /\ worker' = "busy" /\ tool' = FALSE /\ voice' = "silent" /\ player' = "off"
                        ELSE /\ UNCHANGED <<turn, tool, worker>>
                             /\ voice' = (IF voice = "held" THEN "speaking" ELSE voice)
                             /\ player' = (IF player = "paused" THEN "on" ELSE player)
             /\ UNCHANGED <<asleep, helper>>
SaidNothing == /\ take /\ micOpen /\ ~(call /\ ~words /\ player # "paused") /\ NoTake /\ micOpen' = FALSE
               /\ voice' = (IF voice = "held" THEN "speaking" ELSE voice)
               /\ player' = (IF player = "paused" THEN "on" ELSE player)
               /\ UNCHANGED <<asleep, turn, tool, asking, helper, worker>>

HearsWords == take /\ micOpen /\ ~words /\ words' = TRUE /\ old' = FALSE /\ UNCHANGED <<asleep, take, call, turn, tool, asking, voice, helper, worker, player, micOpen>>
\* The microphone helper ends a plain take, or one with words, before the limit. It leaves a quiet call open.
TimePasses == take /\ ~old /\ (~micOpen \/ (call /\ ~words)) /\ old' = TRUE /\ UNCHANGED <<asleep, take, call, words, turn, tool, asking, voice, helper, worker, player, micOpen>>

ToolStarts == turn = "running" /\ worker = "busy" /\ ~tool /\ tool' = TRUE /\ UNCHANGED <<asleep, mic, turn, asking, voice, helper, worker, player, micOpen>>
ToolEnds == tool /\ worker = "busy" /\ tool' = FALSE /\ UNCHANGED <<asleep, mic, turn, asking, voice, helper, worker, player, micOpen>>
NeedsYes == turn = "running" /\ worker = "busy" /\ ~asking /\ asking' = TRUE /\ UNCHANGED <<asleep, mic, turn, tool, voice, helper, worker, player, micOpen>>
YesExpires == asking /\ asking' = FALSE /\ UNCHANGED <<asleep, mic, turn, tool, voice, helper, worker, player, micOpen>>
Speaks == /\ turn = "running" /\ worker = "busy" /\ player = "off"
          /\ voice' = (IF take THEN "held" ELSE "speaking") /\ player' = (IF take THEN "paused" ELSE "on")
          /\ UNCHANGED <<asleep, mic, turn, tool, asking, helper, worker, micOpen>>
SpeechEnds == player = "on" /\ player' = "off" /\ voice' = "silent" /\ UNCHANGED <<asleep, mic, turn, tool, asking, helper, worker, micOpen>>
TurnEnds == turn = "running" /\ worker = "busy" /\ ~asking /\ turn' = "none" /\ worker' = "idle" /\ tool' = FALSE /\ asking' = FALSE
            /\ UNCHANGED <<asleep, mic, voice, helper, player, micOpen>>

HelperDies == helper /\ helper' = FALSE /\ NoTake /\ micOpen' = FALSE /\ player' = "off"
              /\ voice' = (IF voice = "held" THEN "speaking" ELSE voice) /\ UNCHANGED <<asleep, turn, tool, asking, worker>>
HelperBack == ~helper /\ helper' = TRUE /\ UNCHANGED <<asleep, mic, turn, tool, asking, voice, worker, player, micOpen>>
WorkerHangs == worker = "busy" /\ worker' = "hung" /\ UNCHANGED <<asleep, mic, turn, tool, asking, voice, helper, player, micOpen>>
TakeEndLost == take /\ micOpen /\ micOpen' = FALSE /\ UNCHANGED <<asleep, mic, turn, tool, asking, voice, helper, worker, player>>
AudioEndLost == player = "on" /\ player' = "off" /\ UNCHANGED <<asleep, mic, turn, tool, asking, voice, helper, worker, micOpen>>

FixTake == /\ take /\ old /\ ~QuietCall /\ NoTake /\ micOpen' = FALSE /\ voice' = (IF voice = "held" THEN "speaking" ELSE voice)
           /\ player' = (IF player = "paused" THEN "on" ELSE player) /\ UNCHANGED <<asleep, turn, tool, asking, helper, worker>>
FixPlayback == voice = "speaking" /\ player = "off" /\ voice' = "silent" /\ UNCHANGED <<asleep, mic, turn, tool, asking, helper, worker, player, micOpen>>
FixStall == turn = "running" /\ worker = "hung" /\ turn' = "none" /\ worker' = "idle" /\ tool' = FALSE /\ asking' = FALSE
            /\ UNCHANGED <<asleep, mic, voice, helper, player, micOpen>>

Next == Sleep \/ Wake \/ Stop \/ StartTalking \/ HearsWords \/ TimePasses \/ SaidWords \/ SaidNothing \/ ToolStarts \/ ToolEnds \/ NeedsYes \/ YesExpires
        \/ Speaks \/ SpeechEnds \/ TurnEnds \/ HelperDies \/ HelperBack \/ WorkerHangs \/ TakeEndLost \/ AudioEndLost
        \/ FixTake \/ FixPlayback \/ FixStall
Spec == Init /\ [][Next]_vars /\ WF_vars(FixTake) /\ WF_vars(TimePasses) /\ WF_vars(FixPlayback) /\ WF_vars(FixStall) /\ WF_vars(HelperBack)
        /\ SF_vars(TurnEnds) /\ WF_vars(SpeechEnds) /\ WF_vars(YesExpires) /\ SF_vars(SaidNothing)

NeverTalksOverYou == ~(micOpen /\ player = "on")
SaysWhatItDoes == (micOpen => take) /\ (player = "on" => voice = "speaking")
AsleepIsQuiet == asleep => (~take /\ ~micOpen /\ player = "off" /\ worker = "idle" /\ ~asking)
AsksOnlyInATurn == asking => turn = "running"
HeldOnlyWhileYouTalk == (voice = "held") => take
TurnsEnd == (turn = "running") ~> (turn = "none")
TakesEnd == (take /\ ~QuietCall) ~> (~take \/ QuietCall)
\* The limit may only close a microphone that is really gone, or one that keeps the voice waiting.
QuietCallStaysOpen == [][FixTake => (~micOpen \/ voice = "held")]_vars
VoiceComesBack == (voice = "held") ~> (voice # "held")
====
