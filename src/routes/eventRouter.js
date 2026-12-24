const express = require('express');
const eventsController = require('../controllers/eventController');
const eventFaqController = require('../controllers/eventFaqController');
const {
  requireEventManager,
  requireCommunityPermission,
} = require('../utilities/communityEventAuthorization');
const { COMMUNITY_PORTAL_PERMISSIONS: CP } = require('../constants/communityPortalRoles');
const {
  requireCommunityEventAccess,
  requireOwnEventRegistration,
} = require('../middleware/communityEventAccess');

const eventRouter = express.Router();

// Guard these endpoints individually; the router also shares /api with other modules.
eventRouter.get('/events/types', requireCommunityEventAccess, eventsController.getEventTypes);
eventRouter.get(
  '/events/locations',
  requireCommunityEventAccess,
  eventsController.getEventLocations,
);
eventRouter.get('/events', requireCommunityEventAccess, eventsController.getEvents);
eventRouter.post(
  '/events',
  requireCommunityEventAccess,
  requireCommunityPermission(CP.CREATE_EVENTS),
  eventsController.createEvent,
);
eventRouter.get('/events/:id', requireCommunityEventAccess, eventsController.getEventById);
// Organizers edit only their own events; Owners/Administrators edit any event.
eventRouter.put(
  '/events/:id',
  requireCommunityEventAccess,
  requireEventManager('id'),
  eventsController.updateEvent,
);
eventRouter.patch(
  '/events/:id',
  requireCommunityEventAccess,
  requireEventManager('id'),
  eventsController.updateEvent,
);
// Event resources (equipment, rooms, supplies). Organizers/Owners/Administrators add, assign
// and remove them; the assigned Resource Manager can update only their own items.
eventRouter.post(
  '/events/:id/managed-resources',
  requireCommunityEventAccess,
  requireEventManager('id'),
  eventsController.addManagedResource,
);
eventRouter.put(
  '/events/:id/managed-resources/:resourceId',
  requireCommunityEventAccess,
  eventsController.updateManagedResource,
);
eventRouter.delete(
  '/events/:id/managed-resources/:resourceId',
  requireCommunityEventAccess,
  requireEventManager('id'),
  eventsController.removeManagedResource,
);

// Event-scoped FAQs: participants read, the event's organizer (or Owner/Administrator) writes.
eventRouter.get(
  '/events/:eventId/faqs',
  requireCommunityEventAccess,
  eventFaqController.getEventFaqs,
);
eventRouter.post(
  '/events/:eventId/faqs',
  requireCommunityEventAccess,
  requireEventManager('eventId'),
  eventFaqController.createEventFaq,
);
eventRouter.put(
  '/events/:eventId/faqs/:faqId',
  requireCommunityEventAccess,
  requireEventManager('eventId'),
  eventFaqController.updateEventFaq,
);
eventRouter.delete(
  '/events/:eventId/faqs/:faqId',
  requireCommunityEventAccess,
  requireEventManager('eventId'),
  eventFaqController.deleteEventFaq,
);
eventRouter.post(
  '/events/:id/register',
  requireCommunityEventAccess,
  requireOwnEventRegistration,
  eventsController.registerForEvent,
);
eventRouter.delete(
  '/events/:id/register/:userId',
  requireCommunityEventAccess,
  requireOwnEventRegistration,
  eventsController.unregisterFromEvent,
);

eventRouter.post(
  '/events/:eventId/waitlist',
  requireCommunityEventAccess,
  requireOwnEventRegistration,
  eventsController.joinWaitlist,
);
eventRouter.delete(
  '/events/:eventId/waitlist',
  requireCommunityEventAccess,
  requireOwnEventRegistration,
  eventsController.leaveWaitlist,
);
eventRouter.post(
  '/events/:eventId/leave',
  requireCommunityEventAccess,
  eventsController.leaveEvent,
);

module.exports = eventRouter;
