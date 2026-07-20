Use looping to do the implementation phase using the GLM 5.2 model, followed by a QA/review phase using Opus 4.8. Loop to fix the phase until the phase doesn't have any QA issues, then continue to the next phase. I want this looping model to occur autonomously stopping only if there is a question for me or a critical error.

Each phase must be small enough to not use too much context - I'd like to stay under 50% context.

If my LLM plan runs out of tokens, stop and wait for me to issue a 'continue' command.