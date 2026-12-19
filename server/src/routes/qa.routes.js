import { Router } from 'express';

export function createQaRouter({ qaController, requireHostAuth }) {
  const router = Router();

  router.get('/sessions/:id/questions', requireHostAuth, qaController.listHostQuestions);
  router.patch(
    '/sessions/:id/questions/:questionId',
    requireHostAuth,
    qaController.moderateQuestion,
  );
  router.get('/sessions/code/:code/questions', qaController.listParticipantQuestions);
  router.post('/sessions/code/:code/questions', qaController.submitParticipantQuestion);

  return router;
}
