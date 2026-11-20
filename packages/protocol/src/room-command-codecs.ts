import type { RoomCommandMethod } from './host-command.ts'
import { quoteRefsCheck } from './rich-ui-command-codecs.ts'
import {
  parseRoomBoundedSummary,
  parseRoomDelivery,
  parseRoomMember,
  parseRoomMentionTarget,
  parseRoomMessage,
  parseRoomReadState,
  parseRoomRecipientContextUsage,
  parseRoomRecord,
  parseRoomTargetError,
} from './room.ts'
import { booleanCheck, list, literal, nonEmptyString, nonNegInt, nullable, object, posInt, shape, stringMap, type Check } from './validation.ts'

const fileRefsCheck = list(shape({ path: nonEmptyString }))
const modelContractCheck = shape({ providerId: nonEmptyString, modelId: nonEmptyString, effort: nullable(nonEmptyString) })

export const roomRequestSchemas: Record<RoomCommandMethod, Check> = {
  createRoom: shape({ requestId: nonEmptyString, name: nonEmptyString }, {
    initialBotIds: list(nonEmptyString),
    coordinatorBotId: nonEmptyString,
  }),
  getRoom: shape({ roomId: nonEmptyString }),
  listRooms: shape({}, { includeArchived: booleanCheck }),
  addRoomMember: shape({ roomId: nonEmptyString, botId: nonEmptyString, expectedVersion: nonNegInt }),
  removeRoomMember: shape({ roomId: nonEmptyString, botId: nonEmptyString, expectedVersion: nonNegInt }, {
    nextCoordinatorBotId: nullable(nonEmptyString),
  }),
  handoffCoordinator: shape({ roomId: nonEmptyString, nextCoordinatorBotId: nonEmptyString, expectedVersion: nonNegInt }),
  archiveRoom: shape({ roomId: nonEmptyString, expectedVersion: nonNegInt }),
  restoreRoom: shape({ roomId: nonEmptyString, expectedVersion: nonNegInt }),
  sendRoomMessage: shape({ requestId: nonEmptyString, roomId: nonEmptyString, text: nonEmptyString }, {
    mentions: list(parseRoomMentionTarget),
    replyToMessageId: nullable(nonEmptyString),
    cwd: nullable(nonEmptyString),
    fileRefs: fileRefsCheck,
    quoteRefs: quoteRefsCheck,
  }),
  cancelRoomDelivery: shape({ roomId: nonEmptyString, roomMessageId: nonEmptyString }, { deliveryId: nullable(nonEmptyString) }),
  markRoomRead: shape({ roomId: nonEmptyString, roomMessageId: nonEmptyString, seenContentVersion: nonNegInt, seenIsFinal: booleanCheck }),
  roomMessages: shape({ roomId: nonEmptyString }, {
    afterSeq: nullable(nonNegInt),
    beforeSeq: nullable(nonNegInt),
    limit: posInt,
  }),
  roomContextUsage: shape({ roomId: nonEmptyString }, { mentionedBotIds: list(nonEmptyString) }),
  createRoomSummary: value => {
    shape({
      requestId: nonEmptyString,
      roomId: nonEmptyString,
      generatorBotId: nonEmptyString,
      fromSeq: nonNegInt,
      toSeq: nonNegInt,
      sourceMessageIds: list(nonEmptyString),
      sourceVersions: stringMap(nonNegInt),
      authorityVersion: nonNegInt,
      modelContract: modelContractCheck,
      summaryText: nonEmptyString,
    }, { correctionMessageIds: list(nonEmptyString) })(value)
    const item = value as { fromSeq: number; toSeq: number; sourceMessageIds: readonly string[]; sourceVersions: Record<string, number> }
    if (item.toSeq < item.fromSeq) throw new Error('summary toSeq must be >= fromSeq')
    for (const id of item.sourceMessageIds) {
      if (!Object.hasOwn(item.sourceVersions, id)) throw new Error('summary sourceVersions must cover every sourceMessageId')
    }
  },
}

const roomDetailCheck: Check = value => {
  shape({ room: parseRoomRecord, members: list(parseRoomMember) })(value)
  const item = value as { room: { roomId: string }; members: readonly { roomId: string }[] }
  for (const member of item.members) {
    if (member.roomId !== item.room.roomId) throw new Error('room member roomId mismatch')
  }
}

const roomMemberMutationCheck: Check = value => {
  shape({ room: parseRoomRecord, member: parseRoomMember })(value)
  const item = value as { room: { roomId: string }; member: { roomId: string } }
  if (item.member.roomId !== item.room.roomId) throw new Error('room member roomId mismatch')
}

const sendRoomAcceptedShape = shape({
  kind: literal('accepted'),
  message: parseRoomMessage,
  deliveries: list(parseRoomDelivery),
})

const sendRoomRejectedShape = shape({
  kind: literal('rejected_targets'),
  error: parseRoomTargetError,
})

const sendRoomResultCheck: Check = value => {
  const item = object(value)
  if (item.kind === 'accepted') {
    sendRoomAcceptedShape(item)
    const accepted = item as { message: { roomId: string; roomMessageId: string }; deliveries: readonly { roomId: string; roomMessageId: string }[] }
    if (accepted.deliveries.length === 0) throw new Error('accepted room message requires at least one delivery')
    for (const delivery of accepted.deliveries) {
      if (delivery.roomId !== accepted.message.roomId || delivery.roomMessageId !== accepted.message.roomMessageId) {
        throw new Error('room delivery message mismatch')
      }
    }
    return
  }
  if (item.kind === 'rejected_targets') {
    sendRoomRejectedShape(item)
    return
  }
  throw new Error('sendRoomMessage result kind must be accepted or rejected_targets')
}

export const roomResultParsers: Record<RoomCommandMethod, Check> = {
  createRoom: roomDetailCheck,
  getRoom: roomDetailCheck,
  listRooms: list(parseRoomRecord),
  addRoomMember: roomMemberMutationCheck,
  removeRoomMember: roomMemberMutationCheck,
  handoffCoordinator: parseRoomRecord,
  archiveRoom: parseRoomRecord,
  restoreRoom: parseRoomRecord,
  sendRoomMessage: sendRoomResultCheck,
  cancelRoomDelivery: shape({
    cancelledDeliveryIds: list(nonEmptyString),
    alreadyClaimedDeliveryIds: list(nonEmptyString),
    deliveries: list(parseRoomDelivery),
  }),
  markRoomRead: parseRoomReadState,
  roomMessages: shape({
    messages: list(parseRoomMessage),
    deliveries: list(parseRoomDelivery),
    readStates: list(parseRoomReadState),
    hasMore: booleanCheck,
  }),
  roomContextUsage: shape({
    roomId: nonEmptyString,
    recipients: list(parseRoomRecipientContextUsage),
  }),
  createRoomSummary: parseRoomBoundedSummary,
}
