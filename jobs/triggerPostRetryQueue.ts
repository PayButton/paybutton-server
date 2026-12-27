import { Queue } from 'bullmq'
import { redisBullMQ } from 'redis/clientInstance'
import { TRIGGER_POST_RETRY_QUEUE_NAME } from 'constants/index'

export interface TriggerPostRetryJobData {
  // identifies all the attempts of one trigger execution
  retryId: string
  triggerId: string
  // trigger config when first attempted: the retry is dropped if it changes
  postURL: string
  postData: string
  // exactly what was posted on the first attempt
  postedData: unknown
  // number of the attempt this job makes (the first retry is attempt 2)
  attempt: number
  firstAttemptAt: number
}

let queue: Queue<TriggerPostRetryJobData> | undefined

// Created on first use, so importing this module doesn't open a connection.
function getQueue (): Queue<TriggerPostRetryJobData> {
  queue ??= new Queue<TriggerPostRetryJobData>(TRIGGER_POST_RETRY_QUEUE_NAME, { connection: redisBullMQ })
  return queue
}

export async function enqueueTriggerPostRetry (data: TriggerPostRetryJobData, delay: number): Promise<void> {
  await getQueue().add('retryTriggerPost', data, {
    jobId: `${data.retryId}-${data.attempt}`,
    delay,
    removeOnComplete: true,
    removeOnFail: true
  })
}
