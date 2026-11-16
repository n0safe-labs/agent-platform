import { createContext, useContext } from 'react';

/** What a card may ask of the thread around it. Outside a thread (tests, previews) nothing happens. */
export interface CardActions {
    /** Put this text in the composer (it is never sent for the person). */
    compose: (text: string) => void;
    /** Keep this job in front of the conversation and start a question about it. */
    askAboutJob?: (job: { id: string; title: string; sourceRef?: string | null }) => void;
}

const CardActionsContext = createContext<CardActions>({ compose: () => undefined });

export const CardActionsProvider = CardActionsContext.Provider;
export const useCardActions = (): CardActions => useContext(CardActionsContext);
