from kafka import KafkaConsumer

consumer = KafkaConsumer("payments", group_id="billing")


def give_up(producer, message):
    producer.send("payments.DLT", message)


def setup(channel):
    channel.queue_declare(queue="invoices", arguments={"x-dead-letter-exchange": "invoices.dlx"})
