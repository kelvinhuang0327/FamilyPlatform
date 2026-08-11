export type MathChallengeOperator = '+' | '-' | '×' | '÷';

export interface MathChallengeQuestion {
  readonly num1: number;
  readonly num2: number;
  readonly operator: MathChallengeOperator;
  readonly answer: number;
}

export type MathChallengeResult = 'correct' | 'incorrect' | null;

export interface MathChallengeState {
  readonly totalQuestions: number;
  readonly questionNumber: number;
  readonly currentQuestion: MathChallengeQuestion;
  readonly score: number;
  readonly correctCount: number;
  readonly combo: number;
  readonly completed: boolean;
  readonly pendingAdvance: boolean;
  readonly feedback: string | null;
  readonly lastResult: MathChallengeResult;
  readonly stars: number;
}

export const MATH_CHALLENGE_TOTAL_QUESTIONS = 15;
export const MATH_CHALLENGE_OPERATORS: readonly MathChallengeOperator[] = ['+', '-', '×', '÷'];

type RandomSource = () => number;

const randomIndex = (length: number, random: RandomSource): number => {
  if (length <= 0) throw new RangeError('Cannot choose from an empty operator list.');
  return Math.min(length - 1, Math.floor(random() * length));
};

export const createMathChallengeQuestion = (
  random: RandomSource = Math.random,
): MathChallengeQuestion => {
  const operator = MATH_CHALLENGE_OPERATORS[randomIndex(MATH_CHALLENGE_OPERATORS.length, random)]!;
  switch (operator) {
    case '+': {
      const num1 = Math.floor(random() * 50) + 1;
      const num2 = Math.floor(random() * 50) + 1;
      return { num1, num2, operator, answer: num1 + num2 };
    }
    case '-': {
      const num1 = Math.floor(random() * 50) + 20;
      const num2 = Math.floor(random() * num1);
      return { num1, num2, operator, answer: num1 - num2 };
    }
    case '×': {
      const num1 = Math.floor(random() * 12) + 1;
      const num2 = Math.floor(random() * 12) + 1;
      return { num1, num2, operator, answer: num1 * num2 };
    }
    case '÷': {
      const num2 = Math.floor(random() * 10) + 2;
      const answer = Math.floor(random() * 10) + 1;
      return { num1: num2 * answer, num2, operator, answer };
    }
  }
};

export const getMathChallengeStars = (
  correctCount: number,
  totalQuestions: number = MATH_CHALLENGE_TOTAL_QUESTIONS,
): number => {
  if (!Number.isInteger(totalQuestions) || totalQuestions < 1) {
    throw new RangeError('Total questions must be a positive integer.');
  }
  const accuracy = correctCount / totalQuestions;
  if (accuracy >= 0.9) return 3;
  if (accuracy >= 0.7) return 2;
  return 1;
};

export const createInitialMathChallengeState = (
  random: RandomSource = Math.random,
): MathChallengeState => ({
  totalQuestions: MATH_CHALLENGE_TOTAL_QUESTIONS,
  questionNumber: 1,
  currentQuestion: createMathChallengeQuestion(random),
  score: 0,
  correctCount: 0,
  combo: 0,
  completed: false,
  pendingAdvance: false,
  feedback: null,
  lastResult: null,
  stars: 0,
});

export const submitMathAnswer = (
  state: MathChallengeState,
  answer: number,
): MathChallengeState => {
  if (state.completed || state.pendingAdvance || !Number.isInteger(answer)) return state;

  if (answer === state.currentQuestion.answer) {
    const points = 100 + state.combo * 20;
    return {
      ...state,
      score: state.score + points,
      correctCount: state.correctCount + 1,
      combo: state.combo + 1,
      pendingAdvance: true,
      feedback: `✅ 正確！ +${points}`,
      lastResult: 'correct',
    };
  }

  return {
    ...state,
    combo: 0,
    pendingAdvance: true,
    feedback: `❌ 答案是 ${state.currentQuestion.answer}`,
    lastResult: 'incorrect',
  };
};

export const advanceMathChallenge = (
  state: MathChallengeState,
  random: RandomSource = Math.random,
): MathChallengeState => {
  if (state.completed || !state.pendingAdvance) return state;
  if (state.questionNumber >= state.totalQuestions) {
    return {
      ...state,
      completed: true,
      pendingAdvance: false,
      stars: getMathChallengeStars(state.correctCount, state.totalQuestions),
    };
  }

  return {
    ...state,
    questionNumber: state.questionNumber + 1,
    currentQuestion: createMathChallengeQuestion(random),
    pendingAdvance: false,
    feedback: null,
    lastResult: null,
  };
};

export const restartMathChallenge = (
  random: RandomSource = Math.random,
): MathChallengeState => createInitialMathChallengeState(random);
